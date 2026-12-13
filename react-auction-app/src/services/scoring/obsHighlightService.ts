import { get, onValue, push, ref, runTransaction, set, type Database } from 'firebase/database';
import type { HighlightCapture, HighlightSelection, LiveScore, OBSReplayConfig } from '../../types/scoring';
import { obsService } from '../obsService';
import { CRICKET_PLAYER_HIGHLIGHTS_SCENE, CRICKET_SUPER_MOVEMENTS_CONTROL } from '../obsStreamingPresetService';
import { realtimeSync } from '../realtimeSync';

class OBSHighlightService {
  private queue: Promise<unknown> = Promise.resolve();

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.queue.then(action, action);
    this.queue = next;
    return next;
  }

  async markFielding(basePath: string, matchId: string, score: LiveScore, playerId: string, playerName: string): Promise<void> {
    const db = realtimeSync.getDatabase();
    if (!db) throw new Error('Scoring database is not connected.');
    if (!playerId.trim() || !playerName.trim()) throw new Error('Enter the fielder ID and name.');
    const config = await get(ref(db, `${basePath}/overlayConfig/obsReplayConfig`));
    if (!config.val()?.automaticHighlights) throw new Error('Enable automatic highlights first.');
    const eventRef = push(ref(db, `${basePath}/matches/${matchId}/highlightCaptures`));
    if (!eventRef.key) throw new Error('Could not allocate a fielding highlight.');
    await set(eventRef, {
      id: eventRef.key, matchId, innings: score.currentInnings,
      battingTeamId: score.battingTeamId, bowlingTeamId: score.bowlingTeamId,
      playerId: playerId.trim(), playerName: playerName.trim(), fielderId: playerId.trim(),
      bowlerId: score.currentBowler.playerId, type: 'fielding', brilliantFielding: true,
      stats: `${playerName.trim()} · Brilliant fielding · ${score.runs}/${score.wickets} (${score.overs})`,
      timestamp: Date.now(), status: 'pending',
    } satisfies HighlightCapture);
  }

  private async command(payload: Record<string, unknown>, capture = false): Promise<void> {
    if (!obsService.isConnected()) throw new Error('Connect OBS before using highlights.');
    const response = await obsService.request<{ inputSettings: { text?: string } }>('GetInputSettings', { inputName: CRICKET_SUPER_MOVEMENTS_CONTROL });
    const control = JSON.parse(response.inputSettings.text || '{}');
    if (Date.now() - Number(control.readyAt || 0) > 5000) throw new Error('Load the replay helper in OBS Tools > Scripts and run Match Setup.');
    if (['armed', 'copying', 'playing', 'requested'].includes(control.status)) throw new Error('OBS replay helper is busy. Return live or wait for the current operation.');
    if (capture) {
      const buffer = await obsService.request<{ outputActive: boolean }>('GetReplayBufferStatus');
      if (!buffer.outputActive) throw new Error('Enable and start the OBS Replay Buffer.');
    }
    const requestId = crypto.randomUUID();
    await obsService.request('SetInputSettings', { inputName: CRICKET_SUPER_MOVEMENTS_CONTROL, overlay: true,
      inputSettings: { text: JSON.stringify({ ...control, ...payload, requestId, armedAt: Date.now(), status: capture ? 'armed' : 'requested', error: '' }) } });
    try {
      if (capture) await obsService.request('SaveReplayBuffer');
      for (let attempt = 0; attempt < 200; attempt++) {
        const result = await obsService.request<{ inputSettings: { text?: string } }>('GetInputSettings', { inputName: CRICKET_SUPER_MOVEMENTS_CONTROL });
        const state = JSON.parse(result.inputSettings.text || '{}');
        if (state.requestId !== requestId) throw new Error('Another OBS operator replaced the highlight request.');
        if (['saved', 'playing', 'completed'].includes(state.status)) return;
        if (state.status === 'error') throw new Error(state.error || 'OBS highlight operation failed.');
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new Error('OBS replay helper timed out. Check disk space and the OBS script log.');
    } catch (error) {
      try {
        const response = await obsService.request<{ inputSettings: { text?: string } }>('GetInputSettings', { inputName: CRICKET_SUPER_MOVEMENTS_CONTROL });
        const state = JSON.parse(response.inputSettings.text || '{}');
        if (state.requestId === requestId && ['armed', 'requested'].includes(state.status)) {
          await obsService.request('SetInputSettings', { inputName: CRICKET_SUPER_MOVEMENTS_CONTROL, overlay: true,
            inputSettings: { text: JSON.stringify({ ...state, status: 'error', error: String(error) }) } });
        }
      } catch (cleanupError) { console.error('[OBSHighlights] Could not clear failed request:', cleanupError); }
      throw error;
    }
  }

  watchCaptures(db: Database, basePath: string, matchId: string, config: OBSReplayConfig, report: (message: string) => void): () => void {
    let active = true;
    const pending = new Set<string>();
    const interrupted = new Set<string>();
    const unsubscribe = onValue(ref(db, `${basePath}/matches/${matchId}/highlightCaptures`), snapshot => {
      if (!config.automaticHighlights || !snapshot.exists()) return;
      snapshot.forEach(child => {
        const event = child.val() as HighlightCapture;
        if (event.status === 'running' && !pending.has(event.id) && !interrupted.has(event.id)) {
          interrupted.add(event.id);
          report(`Capture for ${event.playerName} is running or was interrupted. Check the OBS replay helper before continuing.`);
        }
        if (event.status !== 'pending' || pending.has(event.id)) return;
        pending.add(event.id);
        void this.enqueue(async () => {
          if (!active) return;
          const eventRef = ref(db, `${basePath}/matches/${matchId}/highlightCaptures/${child.key}`);
          const claim = await runTransaction(eventRef, current => {
            if (!current || current.status !== 'pending') return;
            return { ...current, status: 'running' };
          });
          if (!claim.committed) return;
          try {
            const captureWindowMs = Math.max(5, Math.min(60, config.replayDurationSeconds ?? 14)) * 1000;
            if (Date.now() - event.timestamp > captureWindowMs) throw new Error('Capture expired: the delivery is no longer in the replay buffer.');
            await this.command({ operation: 'capture', namespace: basePath, capture: event }, true);
            await runTransaction(eventRef, current => current ? { ...current, status: 'saved', error: null } : undefined);
            report(`Saved ${event.type} highlight for ${event.playerName}`);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await runTransaction(eventRef, current => current ? { ...current, status: 'error', error: message } : undefined);
            report(`Highlight capture failed: ${message}`);
          }
        }).catch(error => { console.error('[OBSHighlights]', error); report(`Highlight capture failed: ${String(error)}`); })
          .finally(() => pending.delete(event.id));
      });
    }, error => report(`Highlight subscription failed: ${error.message}`));
    return () => { active = false; unsubscribe(); };
  }

  play(basePath: string, matchId: string, selection: HighlightSelection, config: OBSReplayConfig): Promise<void> {
    if (!config.automaticHighlights) return Promise.reject(new Error('Enable automatic highlights and run Match Setup first.'));
    if (config.highlightSceneName && config.highlightSceneName === config.liveSceneName)
      return Promise.reject(new Error('Choose a highlight scene different from Live.'));
    return this.enqueue(async () => {
      const db = realtimeSync.getDatabase();
      if (!db) throw new Error('Scoring database is not connected.');
      const snapshot = await get(ref(db, `${basePath}/matches/${matchId}/highlightCaptures`));
      const captures = snapshot.val() as Record<string, HighlightCapture> | null;
      const allowedIds = Object.values(captures || {}).filter(event => event.status === 'saved').map(event => event.id);
      await this.command({ operation: 'play', namespace: basePath, matchId, selection, allowedIds,
        sceneName: config.highlightSceneName || CRICKET_PLAYER_HIGHLIGHTS_SCENE, liveSceneName: config.liveSceneName || 'Cricket - Live' });
    });
  }
}

export const obsHighlightService = new OBSHighlightService();
