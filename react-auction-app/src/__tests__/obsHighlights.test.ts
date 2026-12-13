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
  runTransaction: mocks.transaction,
  onValue: (_ref: unknown, listener: (snapshot: unknown) => void) => {
    mocks.listener = listener;
    return () => {};
  },
}));
import { obsHighlightService } from '../services/scoring/obsHighlightService';

const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const snapshot = () => ({ exists: () => true, forEach: (callback: (child: unknown) => void) => callback({ key: 'ball1', val: () => mocks.event }) });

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
    mocks.get.mockResolvedValue({ val: () => ({ ball1: mocks.event }) });
  });

  it('claims repeated snapshots once and sends scoring metadata to the host', async () => {
    const report = vi.fn();
    const stop = obsHighlightService.watchCaptures({} as never, 'tenants/a/scoring', 'm1', { buttons: [], automaticHighlights: true }, report);
    mocks.listener?.(snapshot()); mocks.listener?.(snapshot());
    await flush();
    expect(mocks.request.mock.calls.filter(([type]) => type === 'SaveReplayBuffer')).toHaveLength(1);
    expect(mocks.control).toMatchObject({ namespace: 'tenants/a/scoring', operation: 'capture', capture: { id: 'ball1', innings: 1, playerId: 'p1' } });
    expect(mocks.event?.status).toBe('saved');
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
    mocks.get.mockResolvedValue({ val: () => ({ valid: { ...mocks.event, id: 'valid', status: 'saved' } }) });
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (type, data) => {
      const result = await original(type, data);
      if (type === 'SetInputSettings') mocks.control.status = 'playing';
      return result;
    });
    await obsHighlightService.play('tenants/a/scoring', 'm1', { kind: 'batting', innings: 1 }, { buttons: [], automaticHighlights: true });
    expect(mocks.control.allowedIds).toEqual(['valid']);
    stop();
  });
});
