import { get, onValue, ref, remove, runTransaction, set, type Database } from 'firebase/database';
import type {
  HelperUploadEvent, HighlightAssetLocation, HighlightManagementConfig, HighlightStorageState, InterruptionShowState,
} from '../../types/highlights';
import type { HighlightCapture, LiveScore, MatchSetup } from '../../types/scoring';
import { normalizeHighlightConfig } from './highlightConfig';

const clean = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const STORAGE_LOCATIONS = ['local', 'cloud'] as const;

/** Keeps stored locations inside the shape enforced by database.rules.json. */
function cleanLocation(location: HighlightAssetLocation): HighlightAssetLocation {
  const { status, path, error, updatedAt, seq } = location;
  return clean({ status, path, error: error?.slice(0, 500), updatedAt, seq });
}

/** Applies helper events in sequence order; replayed or older events never overwrite newer states. */
export function mergeHelperEvent(capture: HighlightCapture, event: HelperUploadEvent): HighlightCapture | undefined {
  const storage: HighlightStorageState = { ...capture.storage };
  let changed = false;
  for (const key of STORAGE_LOCATIONS) {
    const next = event[key];
    if (!next || (storage[key]?.seq ?? 0) >= event.seq) continue;
    storage[key] = cleanLocation({ ...next, seq: event.seq });
    changed = true;
  }
  return changed ? { ...capture, storage } : undefined;
}

/** Repository pattern: the only place that knows HMS RTDB paths. All paths are tenant-scoped by basePath. */
export class HighlightRepository {
  private readonly db: Database;
  readonly basePath: string;

  constructor(db: Database, basePath: string) {
    this.db = db;
    this.basePath = basePath;
  }

  configPath(): string { return `${this.basePath}/overlayConfig/highlightManagement`; }
  capturesPath(matchId: string): string { return `${this.basePath}/matches/${matchId}/highlightCaptures`; }
  capturePath(matchId: string, captureId: string): string { return `${this.capturesPath(matchId)}/${captureId}`; }
  showPath(matchId: string): string { return `${this.basePath}/matches/${matchId}/interruptionShow`; }

  async loadConfig(): Promise<HighlightManagementConfig> {
    return normalizeHighlightConfig((await get(ref(this.db, this.configPath()))).val());
  }

  saveConfig(config: HighlightManagementConfig): Promise<void> {
    return set(ref(this.db, this.configPath()), clean(config));
  }

  subscribeConfig(callback: (config: HighlightManagementConfig) => void, onError?: (error: Error) => void): () => void {
    return onValue(ref(this.db, this.configPath()), snapshot => callback(normalizeHighlightConfig(snapshot.val())), onError);
  }

  async listCaptures(matchId: string): Promise<HighlightCapture[]> {
    const value = (await get(ref(this.db, this.capturesPath(matchId)))).val() as Record<string, HighlightCapture> | null;
    return Object.values(value || {});
  }

  subscribeCaptures(matchId: string, callback: (captures: HighlightCapture[]) => void, onError?: (error: Error) => void): () => void {
    return onValue(ref(this.db, this.capturesPath(matchId)), snapshot => callback(Object.values(snapshot.val() || {})), onError);
  }

  /** Atomically moves a capture between states; returns false when another dock already did. */
  async transition(matchId: string, captureId: string, change: (current: HighlightCapture) => HighlightCapture | undefined): Promise<boolean> {
    const result = await runTransaction(ref(this.db, this.capturePath(matchId, captureId)), current => current ? change(current) : undefined);
    return result.committed;
  }

  /** Dock-side state change that keeps the last helper sequence so older helper events stay ignored. */
  async setLocation(matchId: string, captureId: string, location: keyof HighlightStorageState, value: HighlightAssetLocation): Promise<void> {
    await runTransaction(ref(this.db, `${this.capturePath(matchId, captureId)}/storage/${location}`),
      (current: HighlightAssetLocation | null) => cleanLocation({ ...value, seq: value.seq ?? current?.seq }));
  }

  /**
   * Writes one OBS-helper storage event. Unknown captures (for example an undone ball) are left absent:
   * returning null for an empty node is a no-op, while a non-empty server value reruns the update.
   */
  async applyHelperEvent(event: HelperUploadEvent): Promise<boolean> {
    const result = await runTransaction(ref(this.db, this.capturePath(event.matchId, event.captureId)),
      (current: HighlightCapture | null) => current === null ? null : mergeHelperEvent(current, event));
    return result.committed;
  }

  setShow(matchId: string, state: InterruptionShowState): Promise<void> {
    return set(ref(this.db, this.showPath(matchId)), clean(state));
  }

  clearShow(matchId: string): Promise<void> {
    return remove(ref(this.db, this.showPath(matchId)));
  }

  async loadShow(matchId: string): Promise<InterruptionShowState | null> {
    return (await get(ref(this.db, this.showPath(matchId)))).val() as InterruptionShowState | null;
  }

  subscribeShow(matchId: string, callback: (show: InterruptionShowState | null) => void, onError?: (error: Error) => void): () => void {
    return onValue(ref(this.db, this.showPath(matchId)), snapshot => callback(snapshot.val()), onError);
  }

  /** Live match setup + score, used by the interruption overlay marquee. */
  subscribeMatch(matchId: string, callback: (match: { setup: MatchSetup | null; live: LiveScore | null }) => void, onError?: (error: Error) => void): () => void {
    const state: { setup: MatchSetup | null; live: LiveScore | null } = { setup: null, live: null };
    const stops = (['setup', 'live'] as const).map(key => onValue(ref(this.db, `${this.basePath}/matches/${matchId}/${key}`), snapshot => {
      (state as Record<string, unknown>)[key] = snapshot.val();
      callback({ ...state });
    }, onError));
    return () => stops.forEach(stop => stop());
  }

  subscribeInterruption(matchId: string, callback: (interruption: MatchSetup['interruption']) => void, onError?: (error: Error) => void): () => void {
    return onValue(ref(this.db, `${this.basePath}/matches/${matchId}/setup/interruption`), snapshot => callback(snapshot.val()), onError);
  }

  async loadMatch(matchId: string): Promise<{ setup: MatchSetup | null; live: LiveScore | null }> {
    const [setup, live] = await Promise.all([
      get(ref(this.db, `${this.basePath}/matches/${matchId}/setup`)),
      get(ref(this.db, `${this.basePath}/matches/${matchId}/live`)),
    ]);
    return { setup: setup.val() as MatchSetup | null, live: live.val() as LiveScore | null };
  }
}
