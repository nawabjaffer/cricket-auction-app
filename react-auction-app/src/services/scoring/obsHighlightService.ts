import { get, push, ref, set, type Database } from 'firebase/database';
import type { HighlightManagementConfig } from '../../types/highlights';
import type { HighlightCapture, HighlightSelection, LiveScore, OBSReplayConfig } from '../../types/scoring';
import { obsService } from '../obsService';
import { CRICKET_PLAYER_HIGHLIGHTS_SCENE } from '../obsStreamingPresetService';
import { realtimeSync } from '../realtimeSync';
import { normalizeHighlightConfig } from '../highlights/highlightConfig';
import { HighlightRepository } from '../highlights/highlightRepository';
import { ObsHelperChannel } from '../highlights/obsHelperChannel';
import { buildPlaylist } from '../highlights/playlistStrategies';
import { cloudConnection, createHighlightStorage, type HighlightStorage } from '../highlights/storageProviders';
import { cloudUploadProblem, HelperUploadStatusSync } from '../highlights/uploadStatusSync';

export interface PlaybackOptions {
  sceneName: string;
  liveSceneName: string;
  segmentSeconds: number;
  loop?: boolean;
  intro?: { url?: string; seconds: number };
}

export interface HelperPlaybackEntry { id: string; stats: string; path?: string; cloudPath?: string }

/** Queued or uploading states older than this are treated as lost (for example OBS restarted mid-upload). */
export const STALE_UPLOAD_MS = 15 * 60_000;

function needsUpload(capture: HighlightCapture, now: number): boolean {
  const cloud = capture.storage?.cloud;
  if (capture.status !== 'saved' || capture.storage?.local?.status === 'deleted') return false;
  if (!cloud || cloud.status === 'error') return true;
  return (cloud.status === 'queued' || cloud.status === 'uploading') && now - cloud.updatedAt > STALE_UPLOAD_MS;
}

function database(): Database {
  const db = realtimeSync.getDatabase();
  if (!db) throw new Error('Scoring database is not connected.');
  return db;
}

/** Maps captures to helper entries; captures without any stored copy are skipped. */
export function toPlaybackEntries(captures: HighlightCapture[], storage: HighlightStorage): HelperPlaybackEntry[] {
  return captures.flatMap(capture => {
    const source = storage.playbackSource(capture);
    return source ? [{ id: capture.id, stats: capture.stats, ...source }] : [];
  });
}

/**
 * Facade for HMS capture, playback, cloud sync and retention. Every OBS helper
 * operation goes through one serial queue because the helper handles one request at a time.
 */
class OBSHighlightService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly channel = new ObsHelperChannel(obsService);

  enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.queue.then(action, action);
    this.queue = next;
    return next;
  }

  async markFielding(basePath: string, matchId: string, score: LiveScore, playerId: string, playerName: string): Promise<void> {
    const db = database();
    if (!playerId.trim() || !playerName.trim()) throw new Error('Enter the fielder ID and name.');
    const config = await get(ref(db, `${basePath}/overlayConfig/obsReplayConfig`));
    if (!config.val()?.automaticHighlights) throw new Error('Enable automatic highlights first.');
    const repository = new HighlightRepository(db, basePath);
    const eventRef = push(ref(db, repository.capturesPath(matchId)));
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

  watchCaptures(db: Database, basePath: string, matchId: string, config: OBSReplayConfig, report: (message: string) => void,
    management: HighlightManagementConfig = normalizeHighlightConfig()): () => void {
    let active = true;
    const pending = new Set<string>();
    const interrupted = new Set<string>();
    const repository = new HighlightRepository(db, basePath);
    let storage: HighlightStorage | undefined;
    try { storage = createHighlightStorage(management.storage); }
    catch (error) { report(`Highlight storage is not configured: ${error instanceof Error ? error.message : String(error)}`); }
    const unsubscribe = repository.subscribeCaptures(matchId, captures => {
      if (!config.automaticHighlights || !storage) return;
      for (const event of captures) {
        if (event.status === 'running' && !pending.has(event.id) && !interrupted.has(event.id)) {
          interrupted.add(event.id);
          report(`Capture for ${event.playerName} is running or was interrupted. Check the OBS replay helper before continuing.`);
        }
        if (event.status !== 'pending' || pending.has(event.id)) continue;
        pending.add(event.id);
        void this.enqueue(() => active ? this.capture(repository, storage!, matchId, event, config, report) : Promise.resolve())
          .catch(error => { console.error('[OBSHighlights]', error); report(`Highlight capture failed: ${String(error)}`); })
          .finally(() => pending.delete(event.id));
      }
    }, error => report(`Highlight subscription failed: ${error.message}`));
    return () => { active = false; unsubscribe(); };
  }

  private async capture(repository: HighlightRepository, storage: HighlightStorage, matchId: string, event: HighlightCapture,
    config: OBSReplayConfig, report: (message: string) => void): Promise<void> {
    const claimed = await repository.transition(matchId, event.id, current => current.status === 'pending' ? { ...current, status: 'running' } : undefined);
    if (!claimed) return;
    try {
      const captureWindowMs = Math.max(5, Math.min(60, config.replayDurationSeconds ?? 14)) * 1000;
      if (Date.now() - event.timestamp > captureWindowMs) throw new Error('Capture expired: the delivery is no longer in the replay buffer.');
      const context = { basePath: repository.basePath, matchId, captureId: event.id, now: Date.now() };
      const result = await this.channel.send({
        operation: 'capture', namespace: repository.basePath, capture: event, storage: storage.captureInstructions(context),
      }, { saveReplay: true });
      const initial = storage.initialState(context, result.savedPath || undefined);
      // Upload progress from the helper log may already be applied; keep the newer state.
      await repository.transition(matchId, event.id, ({ error: _previous, ...current }) => ({ ...current, status: 'saved', storage: { ...initial, ...current.storage } }));
      report(`Saved ${event.type} highlight for ${event.playerName}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await repository.transition(matchId, event.id, current => ({ ...current, status: 'error', error: message }));
      report(`Highlight capture failed: ${message}`);
    }
  }

  /** Sends a resolved playlist to the helper. Shared by operator playlists and interruption packages. */
  playCaptures(basePath: string, matchId: string, captures: HighlightCapture[], management: HighlightManagementConfig, options: PlaybackOptions): Promise<void> {
    const cloud = management.storage.cloud;
    const entries = toPlaybackEntries(captures, createHighlightStorage(management.storage));
    if (!entries.length) return Promise.reject(new Error('No stored clips match this selection.'));
    return this.enqueue(async () => {
      await this.channel.send({
        operation: 'play', namespace: basePath, matchId, entries,
        libraryDirectory: management.storage.local.libraryDirectory || '',
        ...(cloud.enabled ? { ...cloudConnection(cloud), cloudPlayback: cloud.playback } : {}),
        sceneName: options.sceneName, liveSceneName: options.liveSceneName,
        segmentSeconds: options.segmentSeconds, loop: !!options.loop, intro: options.intro || null,
      }, {
        validate: control => {
          if (cloud.enabled && cloud.playback !== 'prefer-local' && control.highlightCloudPlayback !== true)
            throw new Error('Reload the latest OBS highlights helper for synced or remote-only playback.');
        },
      });
    });
  }

  async play(basePath: string, matchId: string, selection: HighlightSelection, config: OBSReplayConfig): Promise<void> {
    if (!config.automaticHighlights) throw new Error('Enable automatic highlights and run Match Setup first.');
    if (config.highlightSceneName && config.highlightSceneName === config.liveSceneName)
      throw new Error('Choose a highlight scene different from Live.');
    const repository = new HighlightRepository(database(), basePath);
    const [management, captures] = await Promise.all([repository.loadConfig(), repository.listCaptures(matchId)]);
    const playlist = buildPlaylist(captures, selection, management.interruption.bestSpellWickets);
    if (!playlist.length) throw new Error('No saved clips match this player/innings selection.');
    await this.playCaptures(basePath, matchId, playlist, management, {
      sceneName: config.highlightSceneName || CRICKET_PLAYER_HIGHLIGHTS_SCENE,
      liveSceneName: config.liveSceneName || 'Cricket - Live',
      segmentSeconds: 5,
    });
  }

  /**
   * Polls the helper heartbeat and writes its upload log to RTDB. Runs on the dock connected to OBS,
   * so the OBS host never needs database write access.
   */
  watchUploadStatus(db: Database, basePath: string, management: HighlightManagementConfig, report: (message: string) => void, matchId?: string, pollMs = 2000): () => void {
    const repository = new HighlightRepository(db, basePath);
    const sync = new HelperUploadStatusSync(basePath, repository);
    const cloud = management.storage.cloud;
    let cacheItems: Pick<HelperPlaybackEntry, 'id' | 'path' | 'cloudPath'>[] = [];
    let lastBatch = '';
    let nextSync = 0;
    const unsubscribe = matchId && cloud.enabled && cloud.playback === 'sync'
      ? repository.subscribeCaptures(matchId, captures => {
        cacheItems = captures.flatMap(capture => {
          const copy = capture.storage?.cloud;
          return capture.status === 'saved' && copy?.status === 'uploaded' && copy.path
            ? [{ id: capture.id, cloudPath: copy.path, path: capture.storage?.local?.path }] : [];
        });
      }, error => report(`Could not read highlights for the OBS cache: ${error.message}`)) : undefined;
    let active = true;
    let warned = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        if (obsService.isConnected()) {
          const control = await this.channel.read();
          await sync.apply(control);
          const problem = cloud.enabled
            ? cloud.playback !== 'prefer-local' && control.highlightCloudPlayback !== true
              ? 'Reload the latest OBS highlights helper for synced or remote-only playback.'
              : cloudUploadProblem(control, cloudConnection(cloud))
            : '';
          if (problem && problem !== warned) report(`Google Storage: ${problem} Clips stay in the local library.`);
          warned = problem;
          if (!problem && active && matchId && cacheItems.length
            && !['armed', 'copying', 'playing', 'requested'].includes(control.status || '')) {
            const items = cacheItems;
            const batch = JSON.stringify(items);
            if (batch !== lastBatch || Date.now() >= nextSync) {
              await this.enqueue(async () => {
                if (!active) return;
                await this.channel.send({
                  operation: 'cache', namespace: basePath, matchId, ...cloudConnection(cloud),
                  libraryDirectory: management.storage.local.libraryDirectory || '', items,
                }, { doneStates: ['completed'] });
                lastBatch = batch;
                nextSync = Date.now() + 60_000;
              });
            }
          }
        }
      } catch (error) {
        console.warn('[OBSHighlights] Upload status sync failed:', error);
      } finally {
        if (active) timer = setTimeout(() => void poll(), pollMs);
      }
    };
    void poll();
    return () => { active = false; unsubscribe?.(); clearTimeout(timer); };
  }

  /** Re-queues cloud uploads that failed, went stale, or were captured before Google Storage was enabled. */
  async retryCloudSync(basePath: string, matchId: string): Promise<number> {
    const repository = new HighlightRepository(database(), basePath);
    const [management, captures] = await Promise.all([repository.loadConfig(), repository.listCaptures(matchId)]);
    if (!createHighlightStorage(management.storage).cloud) throw new Error('Enable Google Storage first.');
    const now = Date.now();
    const items = captures.filter(capture => needsUpload(capture, now)).map(capture => ({ id: capture.id, path: capture.storage?.local?.path || '' }));
    if (!items.length) return 0;
    await Promise.all(items.map(item => repository.setLocation(matchId, item.id, 'cloud', { status: 'queued', updatedAt: now })));
    try {
      await this.enqueue(() => this.channel.send({
        operation: 'sync', namespace: basePath, matchId, items,
        ...cloudConnection(management.storage.cloud), pathPrefix: management.storage.cloud.pathPrefix,
        libraryDirectory: management.storage.local.libraryDirectory || '',
        deleteLocal: !management.storage.local.enabled || management.storage.cloud.playback === 'remote',
      }, { doneStates: ['completed'] }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await Promise.all(items.map(item => repository.setLocation(matchId, item.id, 'cloud', { status: 'error', error: message, updatedAt: Date.now() })));
      throw error;
    }
    return items.length;
  }

  /** Deletes cloud copies past the retention window through the OBS helper, which holds the only write credential. */
  async applyCloudRetention(basePath: string, matchId: string): Promise<number> {
    const repository = new HighlightRepository(database(), basePath);
    const [management, captures] = await Promise.all([repository.loadConfig(), repository.listCaptures(matchId)]);
    const cloud = createHighlightStorage(management.storage).cloud;
    if (!cloud) throw new Error('Enable Google Storage first.');
    const expired = cloud.expired(captures, Date.now());
    if (!expired.length) return 0;
    const result = await this.enqueue(() => this.channel.send({
      operation: 'retention', namespace: basePath, matchId, ...cloudConnection(management.storage.cloud),
      libraryDirectory: management.storage.local.libraryDirectory || '',
      objects: expired.map(capture => ({ id: capture.id, path: capture.storage!.cloud!.path! })),
    }, { doneStates: ['completed'] }));
    const deleted = new Set(Array.isArray(result.deleted) ? result.deleted as string[] : []);
    await Promise.all(expired.filter(capture => deleted.has(capture.id)).map(capture =>
      repository.setLocation(matchId, capture.id, 'cloud', { status: 'expired', path: capture.storage!.cloud!.path, updatedAt: Date.now() })));
    const failed = Array.isArray(result.failed) ? result.failed as { id: string; error: string }[] : [];
    if (failed.length) throw new Error(`${deleted.size} expired clips removed; ${failed.length} failed: ${failed[0].error}`);
    return deleted.size;
  }
}

export const obsHighlightService = new OBSHighlightService();
