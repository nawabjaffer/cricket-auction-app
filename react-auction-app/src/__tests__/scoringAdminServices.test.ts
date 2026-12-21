import { describe, expect, it, vi } from 'vitest';
import type { Database } from 'firebase/database';

const firebase = vi.hoisted(() => ({
  ref: vi.fn((_db: unknown, path: string) => ({ path })),
  push: vi.fn((parent: { path: string }) => ({ key: 'cmd-1', path: `${parent.path}/cmd-1` })),
  set: vi.fn().mockResolvedValue(undefined),
  onValue: vi.fn(() => () => {}),
}));
vi.mock('firebase/database', async importOriginal => ({ ...(await importOriginal<object>()), ...firebase }));

import { initializeScoringAdminServices } from '../services/scoring/scoringAdminServices';
import { obsReplaySourceService } from '../services/scoring/obsReplaySourceService';

describe('Scoring Admin startup', () => {
  it('lets a fresh admin session queue Highlights library relay commands without an OBS connection', async () => {
    await expect(obsReplaySourceService.sendRelayCommand('m1', '__interruption_start__')).rejects.toThrow('OBS relay is not initialized');

    initializeScoringAdminServices({} as Database, 'tenants/demo/scoring');
    await expect(obsReplaySourceService.sendRelayCommand('m1', '__interruption_start__')).resolves.toBe('cmd-1');

    expect(firebase.set).toHaveBeenCalledWith(expect.objectContaining({ path: 'tenants/demo/scoring/obsRelayCommands/cmd-1' }),
      expect.objectContaining({ matchId: 'm1', buttonId: '__interruption_start__', status: 'pending', consumed: false }));
    expect(firebase.onValue).not.toHaveBeenCalled();
  });
});
