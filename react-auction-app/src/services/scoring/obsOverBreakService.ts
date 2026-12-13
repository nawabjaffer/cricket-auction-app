import { get, onValue, ref, update, type Database } from 'firebase/database';
import type { LiveScore, OBSReplayConfig } from '../../types/scoring';
import { obsService } from '../obsService';

export async function startOverBreak(db: Database, basePath: string, matchId: string, config: OBSReplayConfig): Promise<void> {
  const current = await obsService.request<{ currentProgramSceneName: string }>('GetCurrentProgramScene');
  const live = config.liveSceneName || 'Cricket - Live';
  if (config.overBreakSceneName === live) throw new Error('Choose an over-break scene different from Live.');
  if (current.currentProgramSceneName !== live) throw new Error('Return to the live scene before starting an over break.');
  await obsService.request('SetCurrentProgramScene', { sceneName: config.overBreakSceneName || 'InBetweenOver' });
  await update(ref(db, `${basePath}/matches/${matchId}/overlay`), {
    activeOverlay: config.overBreakOverlay || 'bowler', lastUpdated: Date.now(),
  });
}

export function watchOverBreaks(db: Database, basePath: string, matchId: string, config: OBSReplayConfig, report: (message: string) => void): () => void {
  let previous: LiveScore | null = null;
  let active = true;
  let inBreak = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  const returnLive = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!inBreak) return;
    inBreak = false;
    const scene = await obsService.request<{ currentProgramSceneName: string }>('GetCurrentProgramScene');
    if (scene.currentProgramSceneName === (config.overBreakSceneName || 'InBetweenOver')) {
      await obsService.request('SetCurrentProgramScene', { sceneName: config.liveSceneName || 'Cricket - Live' });
    }
  };
  const unsubscribe = onValue(ref(db, `${basePath}/matches/${matchId}/live`), snapshot => {
    if (!snapshot.exists()) return;
    const score = snapshot.val() as LiveScore;
    const prior = previous;
    previous = score;
    if (!prior || score.lastUpdated === prior.lastUpdated || !['timer', 'next_delivery'].includes(config.overBreakMode || 'off')) return;
    queue = queue.then(async () => {
      if (!active) return;
      if (inBreak) await returnLive();
      const completedOver = score.currentInnings === prior.currentInnings && score.overs > prior.overs && Number.isInteger(score.overs);
      if (!completedOver) return;
      const innings = await get(ref(db, `${basePath}/matches/${matchId}/innings/${score.currentInnings}`));
      if (!active || innings.val()?.isCompleted) return;
      await startOverBreak(db, basePath, matchId, config);
      inBreak = true;
      if (!active) { await returnLive(); return; }
      if (config.overBreakMode === 'timer') {
        timer = setTimeout(() => { void returnLive().catch(error => report(`Over-break return failed: ${String(error)}`)); },
          Math.max(1, Math.min(300, config.overBreakSeconds ?? 10)) * 1000);
      }
    }).catch(error => report(`Over-break action failed: ${error instanceof Error ? error.message : String(error)}`));
  }, error => report(`Over-break subscription failed: ${error.message}`));
  return () => {
    active = false;
    unsubscribe();
    if (timer) clearTimeout(timer);
    void returnLive().catch(error => report(`Over-break cleanup failed: ${String(error)}`));
  };
}
