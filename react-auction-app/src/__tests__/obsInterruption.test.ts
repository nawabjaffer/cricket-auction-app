import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HighlightCapture } from '../types/scoring';

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  listeners: {} as Record<string, (snapshot: { val: () => unknown }) => void>,
  request: vi.fn(),
  scene: 'Cricket - Live',
}));
vi.mock('../services/obsService', () => ({ obsService: { isConnected: () => true, request: mocks.request } }));
vi.mock('../services/realtimeSync', () => ({ realtimeSync: { getDatabase: () => ({}) } }));
vi.mock('firebase/database', () => {
  const snap = (path: string) => ({ val: () => mocks.store[path] ?? null });
  return {
    ref: (_db: unknown, path: string) => ({ path }),
    get: async ({ path }: { path: string }) => snap(path),
    set: async ({ path }: { path: string }, value: unknown) => { mocks.store[path] = value; },
    remove: async ({ path }: { path: string }) => { delete mocks.store[path]; },
    update: vi.fn(), push: vi.fn(), runTransaction: vi.fn(),
    onValue: ({ path }: { path: string }, listener: (snapshot: { val: () => unknown }) => void) => {
      mocks.listeners[path] = listener;
      return () => { delete mocks.listeners[path]; };
    },
  };
});
import { obsInterruptionService } from '../services/scoring/obsInterruptionService';
import { obsHighlightService } from '../services/scoring/obsHighlightService';
import { normalizeHighlightConfig } from '../services/highlights/highlightConfig';

const base = 'tenants/a/scoring';
const replay = { buttons: [], automaticHighlights: true, liveSceneName: 'Cricket - Live' };
const clip = (id: string, patch: Partial<HighlightCapture> = {}): HighlightCapture => ({
  id, matchId: 'm1', innings: 1, battingTeamId: 'b', bowlingTeamId: 'a', playerId: 'p', playerName: 'P', bowlerId: 'x',
  type: 'six', stats: id, timestamp: 1, status: 'saved', ...patch,
});
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

describe('Interruption highlights', () => {
  let play: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.scene = 'Cricket - Live';
    mocks.store = {
      [`${base}/overlayConfig/highlightManagement`]: { franchiseIntros: { b: { videoUrl: 'https://cdn/intro.mp4' } } },
      [`${base}/matches/m1/setup`]: { id: 'm1', teamA: { id: 'a', name: 'Lions' }, teamB: { id: 'b', name: 'Tigers' },
        interruption: { kind: 'delayed', reason: 'Rain', updatedAt: 5 } },
      [`${base}/matches/m1/live`]: { battingTeamId: 'b' },
      [`${base}/matches/m1/highlightCaptures`]: { c1: clip('c1'), c2: clip('c2', { status: 'error' }) },
    };
    mocks.request.mockImplementation(async (type: string, data?: { sceneName: string }) => {
      if (type === 'GetCurrentProgramScene') return { currentProgramSceneName: mocks.scene };
      if (type === 'SetCurrentProgramScene') mocks.scene = data!.sceneName;
      return {};
    });
    play = vi.spyOn(obsHighlightService, 'playCaptures').mockResolvedValue();
  });

  it('plays the batting franchise intro and package, and records the overlay show state', async () => {
    const show = await obsInterruptionService.start(base, 'm1', replay);
    expect(show).toMatchObject({ active: true, teamId: 'b', reason: 'Rain', hasIntroVideo: true, clipCount: 1 });
    expect(mocks.store[`${base}/matches/m1/interruptionShow`]).toMatchObject({ active: true, clipCount: 1 });
    expect(play).toHaveBeenCalledWith(base, 'm1', [expect.objectContaining({ id: 'c1' })], expect.anything(), {
      sceneName: 'Cricket - Interruption Highlights', liveSceneName: 'Cricket - Live', segmentSeconds: 5, loop: true,
      intro: { url: 'https://cdn/intro.mp4', seconds: 6 },
    });
  });

  it('keeps the logo screen on air when there are no clips and clears state on failure', async () => {
    mocks.store[`${base}/matches/m1/highlightCaptures`] = {};
    const show = await obsInterruptionService.start(base, 'm1', replay);
    expect(show).toMatchObject({ clipCount: 0, hasIntroVideo: false });
    expect(mocks.scene).toBe('Cricket - Interruption Highlights');
    expect(play).not.toHaveBeenCalled();

    mocks.store[`${base}/matches/m1/highlightCaptures`] = { c1: clip('c1') };
    play.mockRejectedValueOnce(new Error('helper busy'));
    await expect(obsInterruptionService.start(base, 'm1', replay)).rejects.toThrow('helper busy');
    expect(mocks.store[`${base}/matches/m1/interruptionShow`]).toBeUndefined();
  });

  it('stop returns live only while the interruption scene is on air', async () => {
    mocks.scene = 'Cricket - Replay';
    await obsInterruptionService.stop(base, 'm1', replay);
    expect(mocks.scene).toBe('Cricket - Replay');
    mocks.scene = 'Cricket - Interruption Highlights';
    await obsInterruptionService.stop(base, 'm1', replay);
    expect(mocks.scene).toBe('Cricket - Live');
  });

  it('auto-starts once per interruption and returns live when the match resumes', async () => {
    const report = vi.fn();
    const stop = obsInterruptionService.watch({} as never, base, 'm1', replay, normalizeHighlightConfig(), report);
    const emit = (value: unknown) => mocks.listeners[`${base}/matches/m1/setup/interruption`]({ val: () => value });
    emit({ kind: 'delayed', reason: 'Rain', updatedAt: 5 });
    emit({ kind: 'delayed', reason: 'Rain', updatedAt: 5 });
    await flush();
    expect(play).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('Interruption highlights started (1 clips).');
    mocks.scene = 'Cricket - Interruption Highlights';
    emit(null);
    await flush();
    expect(mocks.scene).toBe('Cricket - Live');
    expect(report).toHaveBeenCalledWith('Match resumed; returned to Live.');
    stop();
    expect(obsInterruptionService.watch({} as never, base, 'm1', replay, normalizeHighlightConfig({ interruption: { autoStart: false } }), report)).toBeTypeOf('function');
    expect(mocks.listeners[`${base}/matches/m1/setup/interruption`]).toBeUndefined();
  });
});
