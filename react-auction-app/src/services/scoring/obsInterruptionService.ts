import type { Database } from 'firebase/database';
import type { HighlightManagementConfig, InterruptionShowState } from '../../types/highlights';
import type { LiveScore, MatchSetup, OBSReplayConfig } from '../../types/scoring';
import { obsService } from '../obsService';
import { realtimeSync } from '../realtimeSync';
import { HighlightRepository } from '../highlights/highlightRepository';
import { buildInterruptionPackage } from '../highlights/playlistStrategies';
import { createHighlightStorage } from '../highlights/storageProviders';
import { obsHighlightService, toPlaybackEntries } from './obsHighlightService';

/** The franchise whose intro opens the package: the batting side, else the home team. */
export function introTeamId(match: MatchSetup, score?: LiveScore | null): string {
  return score?.battingTeamId || match.teamA.id;
}

/** Orchestrates the rain/interruption broadcast: franchise intro, highlights package and live marquee. */
class OBSInterruptionService {
  private repository(basePath: string, db?: Database): HighlightRepository {
    const database = db || realtimeSync.getDatabase();
    if (!database) throw new Error('Scoring database is not connected.');
    return new HighlightRepository(database, basePath);
  }

  async start(basePath: string, matchId: string, replayConfig: OBSReplayConfig, reasonOverride?: string, db?: Database): Promise<InterruptionShowState> {
    if (!obsService.isConnected()) throw new Error('Connect OBS before starting interruption highlights.');
    if (!replayConfig.automaticHighlights) throw new Error('Enable automatic highlights and run Match Setup first.');
    const repository = this.repository(basePath, db);
    const [management, { setup, live }, captures] = await Promise.all([
      repository.loadConfig(), repository.loadMatch(matchId), repository.listCaptures(matchId),
    ]);
    if (!setup) throw new Error('Match not found.');
    const liveSceneName = replayConfig.liveSceneName || 'Cricket - Live';
    const { interruption } = management;
    if (interruption.sceneName === liveSceneName) throw new Error('Choose an interruption scene different from Live.');
    const clips = buildInterruptionPackage(captures, interruption.playlists, interruption.bestSpellWickets);
    const entries = toPlaybackEntries(clips, createHighlightStorage(management.storage));
    const teamId = introTeamId(setup, live);
    const intro = management.franchiseIntros[teamId];
    const show: InterruptionShowState = {
      active: true, matchId, teamId,
      reason: reasonOverride?.trim() || setup.interruption?.reason || 'Match interrupted',
      startedAt: Date.now(), introSeconds: interruption.introSeconds,
      hasIntroVideo: !!intro?.videoUrl && entries.length > 0, clipCount: entries.length,
    };
    await repository.setShow(matchId, show);
    try {
      if (!entries.length) {
        // No clips yet: the overlay keeps the animated franchise screen and marquee on air.
        await obsService.request('SetCurrentProgramScene', { sceneName: interruption.sceneName });
      } else {
        await obsHighlightService.playCaptures(basePath, matchId, clips, management, {
          sceneName: interruption.sceneName, liveSceneName,
          segmentSeconds: interruption.segmentSeconds, loop: interruption.loop,
          intro: { url: intro?.videoUrl, seconds: interruption.introSeconds },
        });
      }
      return show;
    } catch (error) {
      await repository.clearShow(matchId).catch(cleanup => console.error('[OBSInterruption]', cleanup));
      throw error;
    }
  }

  /** Returns to Live only if the interruption scene is still on air, then clears the overlay state. */
  async stop(basePath: string, matchId: string, replayConfig: OBSReplayConfig, db?: Database): Promise<void> {
    const repository = this.repository(basePath, db);
    const management = await repository.loadConfig();
    if (obsService.isConnected()) {
      const current = await obsService.request<{ currentProgramSceneName: string }>('GetCurrentProgramScene');
      if (current.currentProgramSceneName === management.interruption.sceneName)
        await obsService.request('SetCurrentProgramScene', { sceneName: replayConfig.liveSceneName || 'Cricket - Live' });
    }
    await repository.clearShow(matchId);
  }

  /** Observer: auto-starts on a new interruption and returns live when the scorer resumes the match. */
  watch(db: Database, basePath: string, matchId: string, replayConfig: OBSReplayConfig, management: HighlightManagementConfig,
    report: (message: string) => void): () => void {
    if (!replayConfig.automaticHighlights || !management.interruption.autoStart) return () => {};
    const repository = this.repository(basePath, db);
    let active = true;
    let handled: number | null = null;
    let busy = Promise.resolve();
    const run = (task: () => Promise<void>) => { busy = busy.then(() => active ? task() : undefined).catch(error => report(`Interruption highlights: ${error instanceof Error ? error.message : String(error)}`)); };
    const unsubscribe = repository.subscribeInterruption(matchId, interruption => run(async () => {
      const show = await repository.loadShow(matchId);
      if (interruption) {
        if (handled === interruption.updatedAt || (show?.active && show.startedAt >= interruption.updatedAt)) return;
        handled = interruption.updatedAt;
        const started = await this.start(basePath, matchId, replayConfig, undefined, db);
        report(started.clipCount ? `Interruption highlights started (${started.clipCount} clips).` : 'Interruption scene on air; no stored clips yet.');
      } else if (show?.active) {
        handled = null;
        await this.stop(basePath, matchId, replayConfig, db);
        report('Match resumed; returned to Live.');
      }
    }), error => report(`Interruption watch failed: ${error.message}`));
    return () => { active = false; unsubscribe(); };
  }
}

export const obsInterruptionService = new OBSInterruptionService();
