import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveScore } from '../types/scoring';

const mocks = vi.hoisted(() => ({
  listener: null as null | ((snapshot: unknown) => void),
  scene: 'Live',
  request: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  get: vi.fn().mockResolvedValue({ val: () => ({ isCompleted: false }) }),
}));
vi.mock('firebase/database', () => ({
  ref: (_db: unknown, path: string) => ({ path }),
  update: mocks.update, get: mocks.get,
  onValue: (_ref: unknown, listener: (snapshot: unknown) => void) => {
    mocks.listener = listener;
    return () => {};
  },
}));
vi.mock('../services/obsService', () => ({ obsService: { request: mocks.request } }));
import { startOverBreak, watchOverBreaks } from '../services/scoring/obsOverBreakService';

const emit = (overs: number, lastUpdated: number) => mocks.listener?.({
  exists: () => true, val: () => ({ overs, lastUpdated, currentInnings: 1 } satisfies Partial<LiveScore>),
});
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe('OBS over breaks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.scene = 'Live';
    mocks.get.mockResolvedValue({ val: () => ({ isCompleted: false }) });
    mocks.request.mockImplementation(async (type, data) => {
      if (type === 'GetCurrentProgramScene') return { currentProgramSceneName: mocks.scene };
      if (type === 'SetCurrentProgramScene') mocks.scene = data.sceneName;
      return {};
    });
  });
  afterEach(() => vi.useRealTimers());

  it('does not replay an old over on load and returns live after configured X seconds', async () => {
    const stop = watchOverBreaks({} as never, 'tenants/a/scoring', 'm1',
      { buttons: [], liveSceneName: 'Live', overBreakMode: 'timer', overBreakSeconds: 7 }, vi.fn());
    emit(1, 1);
    await flush();
    expect(mocks.request).not.toHaveBeenCalled();
    emit(1.5, 2); emit(2, 3);
    await flush();
    expect(mocks.scene).toBe('InBetweenOver');
    expect(mocks.update).toHaveBeenCalledWith({ path: 'tenants/a/scoring/matches/m1/overlay' }, expect.objectContaining({ activeOverlay: 'bowler' }));
    await vi.advanceTimersByTimeAsync(6999);
    expect(mocks.scene).toBe('InBetweenOver');
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.scene).toBe('Live');
    stop();
  });

  it('returns on the next delivery including an illegal ball', async () => {
    const stop = watchOverBreaks({} as never, 'tenants/a/scoring', 'm1',
      { buttons: [], liveSceneName: 'Live', overBreakMode: 'next_delivery' }, vi.fn());
    emit(1.5, 1); emit(2, 2); await flush();
    expect(mocks.scene).toBe('InBetweenOver');
    emit(2, 3); await flush();
    expect(mocks.scene).toBe('Live');
    stop();
  });

  it('does not interrupt DRS or a completed innings', async () => {
    mocks.scene = 'DRS';
    await expect(startOverBreak({} as never, 'tenants/a/scoring', 'm1', { buttons: [], liveSceneName: 'Live' })).rejects.toThrow('Return to the live scene');
    mocks.scene = 'Live';
    mocks.get.mockResolvedValue({ val: () => ({ isCompleted: true }) });
    const stop = watchOverBreaks({} as never, 'tenants/a/scoring', 'm1',
      { buttons: [], liveSceneName: 'Live', overBreakMode: 'timer' }, vi.fn());
    emit(19.5, 1); emit(20, 2); await flush();
    expect(mocks.scene).toBe('Live');
    stop();
  });
});
