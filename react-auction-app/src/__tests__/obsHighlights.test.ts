import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HighlightCapture } from '../types/scoring';

const mocks = vi.hoisted(() => ({
  listener: null as null | ((snapshot: unknown) => void),
  event: null as HighlightCapture | null,
  control: {} as Record<string, unknown>,
  request: vi.fn(),
  get: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock('../services/obsService', () => ({ obsService: { isConnected: () => true, request: mocks.request } }));
vi.mock('../services/realtimeSync', () => ({ realtimeSync: { getDatabase: () => ({}) } }));
vi.mock('firebase/database', () => ({
  ref: (_db: unknown, path: string) => ({ path }), get: mocks.get,
  runTransaction: mocks.transaction, set: vi.fn(), update: vi.fn(), remove: vi.fn(), push: vi.fn(),
  onValue: (_ref: unknown, listener: (snapshot: unknown) => void) => {
    mocks.listener = listener;
    return () => {};
  },
}));
import { obsHighlightService } from '../services/scoring/obsHighlightService';
import { normalizeHighlightConfig } from '../services/highlights/highlightConfig';

const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const snapshot = () => ({ val: () => ({ ball1: mocks.event }) });
const captures = (value: Record<string, unknown>) => mocks.get.mockImplementation(async ({ path }: { path: string }) =>
  ({ val: () => path.endsWith('/highlightCaptures') ? value : null }));

describe('Tagged OBS highlights', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.event = { id: 'ball1', matchId: 'm1', innings: 1, battingTeamId: 'a', bowlingTeamId: 'b',
      playerId: 'p1', playerName: 'Sam', bowlerId: 'p2', type: 'six', stats: 'Sam 50 (30)', timestamp: Date.now(), status: 'pending' };
    mocks.control = { readyAt: Date.now(), replayDirectory: '/video/Cricket Replays', status: 'saved' };
    mocks.transaction.mockImplementation(async (_ref, callback) => {
      const result = callback(mocks.event);
      if (result === undefined) return { committed: false };
      mocks.event = result;
      return { committed: true, snapshot: { val: () => mocks.event } };
    });
    mocks.request.mockImplementation(async (type, data) => {
      if (type === 'GetInputSettings') return { inputSettings: { text: JSON.stringify(mocks.control) } };
      if (type === 'GetReplayBufferStatus') return { outputActive: true };
      if (type === 'SetInputSettings') mocks.control = JSON.parse(data.inputSettings.text);
      if (type === 'SaveReplayBuffer') mocks.control.status = 'saved';
      return {};
    });
    captures({ ball1: mocks.event });
  });

  it('claims repeated snapshots once and sends scoring metadata to the host', async () => {
    const report = vi.fn();
    const stop = obsHighlightService.watchCaptures({} as never, 'tenants/a/scoring', 'm1', { buttons: [], automaticHighlights: true }, report);
    mocks.listener?.(snapshot()); mocks.listener?.(snapshot());
    await flush();
    expect(mocks.request.mock.calls.filter(([type]) => type === 'SaveReplayBuffer')).toHaveLength(1);
    expect(mocks.control).toMatchObject({ namespace: 'tenants/a/scoring', operation: 'capture', capture: { id: 'ball1', innings: 1, playerId: 'p1' },
      storage: { local: { enabled: true } } });
    expect(mocks.event).toMatchObject({ status: 'saved', storage: { local: { status: 'saved' } } });
    expect(mocks.control.storage).not.toHaveProperty('cloud');
    expect(report).toHaveBeenCalledWith('Saved six highlight for Sam');
    stop();
  });

  it('reports failed buffer saves and clears the armed host request', async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (type, data) => {
      if (type === 'SaveReplayBuffer') throw new Error('Disk full');
      return original(type, data);
    });
    const report = vi.fn();
    const stop = obsHighlightService.watchCaptures({} as never, 'tenants/a/scoring', 'm1', { buttons: [], automaticHighlights: true }, report);
    mocks.listener?.(snapshot());
    await flush();
    expect(mocks.event).toMatchObject({ status: 'error', error: 'Disk full' });
    expect(mocks.control.status).toBe('error');
    expect(report).toHaveBeenCalledWith('Highlight capture failed: Disk full');
    stop();
  });

  it('does not save stale action and filters undone events from playback', async () => {
    mocks.event!.timestamp = Date.now() - 61_000;
    const stop = obsHighlightService.watchCaptures({} as never, 'tenants/a/scoring', 'm1', { buttons: [], automaticHighlights: true }, vi.fn());
    mocks.listener?.(snapshot()); await flush();
    expect(mocks.event?.status).toBe('error');
    expect(mocks.request).not.toHaveBeenCalled();
    captures({ valid: { ...mocks.event, id: 'valid', status: 'saved' }, stale: mocks.event });
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (type, data) => {
      const result = await original(type, data);
      if (type === 'SetInputSettings') mocks.control.status = 'playing';
      return result;
    });
    await obsHighlightService.play('tenants/a/scoring', 'm1', { kind: 'batting', innings: 1 }, { buttons: [], automaticHighlights: true });
    expect(mocks.control).toMatchObject({ operation: 'play', segmentSeconds: 5, loop: false, entries: [{ id: 'valid', stats: 'Sam 50 (30)' }] });
    stop();
  });

  it('sends only uploaded cloud entries to the OBS helper in remote-only mode', async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.control.highlightCloudPlayback = true;
    mocks.request.mockImplementation(async (type, data) => {
      const result = await original(type, data);
      if (type === 'SetInputSettings') mocks.control.status = 'playing';
      return result;
    });
    const management = normalizeHighlightConfig({ storage: { cloud: { enabled: true, playback: 'remote', credentialProfile: 'truck' } } });
    const local = { status: 'saved' as const, path: 'clip.mp4', updatedAt: 1 };
    const capture = { ...mocks.event!, status: 'saved' as const, storage: { local } };
    const cloudPath = 'highlights/tenants/a/scoring/m1/Players/c1.mp4';
    await obsHighlightService.playCaptures('tenants/a/scoring', 'm1', [capture, {
      ...capture, id: 'cloud', storage: { local, cloud: { status: 'uploaded', path: cloudPath, updatedAt: 2 } },
    }], management, { sceneName: 'Highlights', liveSceneName: 'Live', segmentSeconds: 5 });
    expect(mocks.control).toMatchObject({ cloudPlayback: 'remote', credentialProfile: 'truck' });
    expect(mocks.control.entries).toEqual([{ id: 'cloud', stats: capture.stats, cloudPath }]);
  });

  it('automatically sends only saved, uploaded clips from the selected match to the cache worker', async () => {
    vi.useFakeTimers();
    const management = normalizeHighlightConfig({ storage: { cloud: { enabled: true, playback: 'sync' } } });
    const original = mocks.request.getMockImplementation()!;
    Object.assign(mocks.control, { highlightCloudPlayback: true, cloudUpload: { ready: true, bucket: management.storage.cloud.bucket } });
    mocks.request.mockImplementation(async (type, data) => {
      const result = await original(type, data);
      if (type === 'SetInputSettings') mocks.control.status = 'completed';
      return result;
    });
    const stop = obsHighlightService.watchUploadStatus({} as never, 'tenants/a/scoring', management, vi.fn(), 'm1');
    try {
      const cloudPath = 'highlights/tenants/a/scoring/m1/Players/c1.mp4';
      const uploaded = { storage: { cloud: { status: 'uploaded', path: cloudPath } } };
      mocks.listener?.({ val: () => ({
        saved: { id: 'saved', status: 'saved', ...uploaded },
        undone: { id: 'undone', status: 'undone', ...uploaded },
        pending: { id: 'pending', status: 'saved' },
      }) });
      await vi.advanceTimersByTimeAsync(4000);
      expect(mocks.control).toMatchObject({ operation: 'cache', matchId: 'm1', items: [{ id: 'saved', cloudPath }] });
      expect(mocks.request.mock.calls.filter(([type]) => type === 'SetInputSettings')).toHaveLength(1);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('runs cloud retention on the OBS helper and marks only confirmed deletions expired', async () => {
    const uploaded = (path: string) => ({ storage: { cloud: { status: 'uploaded', path, updatedAt: 1, seq: 7 } } });
    mocks.get.mockImplementation(async ({ path }: { path: string }) => ({ val: () => path.endsWith('/highlightManagement')
      ? { storage: { cloud: { enabled: true, retentionDays: 1 } } }
      : path.endsWith('/highlightCaptures') ? {
        old: { ...mocks.event, id: 'old', timestamp: 0, status: 'saved', ...uploaded('highlights/tenants/a/scoring/m1/Players/old.mp4') },
        locked: { ...mocks.event, id: 'locked', timestamp: 0, status: 'saved', ...uploaded('highlights/tenants/a/scoring/m1/Players/locked.mp4') },
        fresh: { ...mocks.event, id: 'fresh', status: 'saved', ...uploaded('highlights/tenants/a/scoring/m1/Players/fresh.mp4') },
      } : null }));
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (type, data) => {
      const result = await original(type, data);
      if (type === 'SetInputSettings' && mocks.control.operation === 'retention')
        Object.assign(mocks.control, { status: 'completed', deleted: ['old'], failed: [{ id: 'locked', error: '403 Forbidden' }] });
      return result;
    });
    const written: Record<string, unknown> = {};
    mocks.transaction.mockImplementation(async ({ path }: { path: string }, callback: (value: unknown) => unknown) => {
      written[path] = callback({ status: 'uploaded', updatedAt: 1, seq: 7 });
      return { committed: true };
    });
    await expect(obsHighlightService.applyCloudRetention('tenants/a/scoring', 'm1')).rejects.toThrow('1 expired clips removed; 1 failed: 403 Forbidden');
    expect(mocks.control).toMatchObject({ operation: 'retention', bucket: 'e-auction-store.firebasestorage.app',
      objects: [{ id: 'old', path: 'highlights/tenants/a/scoring/m1/Players/old.mp4' }, { id: 'locked', path: 'highlights/tenants/a/scoring/m1/Players/locked.mp4' }] });
    expect(Object.keys(written)).toEqual(['tenants/a/scoring/matches/m1/highlightCaptures/old/storage/cloud']);
    expect(Object.values(written)[0]).toMatchObject({ status: 'expired', seq: 7 });
  });
});
