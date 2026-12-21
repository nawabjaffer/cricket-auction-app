import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveScore } from '../types/scoring';

const mocks = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  executeRelayCommand: vi.fn(),
  markFielding: vi.fn(),
}));

vi.mock('firebase/database', () => ({
  ref: (_db: unknown, path: string) => path,
  onValue: (path: string, next: (snapshot: { val: () => unknown }) => void) => { next({ val: () => mocks.data[path] ?? null }); return () => undefined; },
}));
vi.mock('../services/realtimeSync', () => ({ realtimeSync: { getDatabase: () => ({}) } }));
vi.mock('../services/tenantPath', () => ({ tenantPath: (path: string) => path }));
vi.mock('../services/scoring', () => ({ scoringService: { subscribeOverlayConfig: () => () => undefined } }));
vi.mock('../services/scoring/obsReplaySourceService', () => ({ obsReplaySourceService: { executeRelayCommand: mocks.executeRelayCommand } }));
vi.mock('../services/scoring/obsHighlightService', () => ({ obsHighlightService: { markFielding: mocks.markFielding } }));

import { HighlightPlaylistControls } from '../components/HighlightPlaylistControls';

const batter = (playerId: string, playerName: string, runs: number) => ({ playerId, playerName, runs, balls: runs, fours: 0, sixes: 0 });
const score = { currentInnings: 1, bowlingTeamId: 'team-b', currentBatsmen: [], allBowlers: [] } as unknown as LiveScore;
const controls = () => render(<HighlightPlaylistControls matchId="m1" score={score} config={{ buttons: [], starRuns: 50 }} report={vi.fn()} />);

describe('HighlightPlaylistControls', () => {
  beforeEach(() => {
    mocks.data = {
      'scoring/matches/m1/innings/1/batsmen': { p1: batter('p1', 'Asha', 62), p2: batter('p2', 'Ben', 8) },
      'scoring/matches/m1/lineups/team-b': { players: [{ playerId: 'f1', playerName: 'Chris', role: 'bowler' }] },
    };
    mocks.executeRelayCommand.mockReset().mockResolvedValue({ success: true });
    mocks.markFielding.mockReset().mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it('picks players and fielders by name and sends their IDs', async () => {
    controls();
    const play = screen.getByRole('button', { name: 'Play highlights' });
    expect(play).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Asha (Star)' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Player' }), { target: { value: 'p1' } });
    await act(async () => { fireEvent.click(play); });
    expect(mocks.executeRelayCommand).toHaveBeenCalledWith('m1', '__highlight_play__', { kind: 'player', innings: 1, playerId: 'p1' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Fielder' }), { target: { value: 'f1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save brilliant fielding' })); });
    expect(mocks.markFielding).toHaveBeenCalledWith('scoring', 'm1', score, 'f1', 'Chris');
  });

  it('falls back to manual player ID entry when no batters are recorded', () => {
    mocks.data = {};
    controls();
    fireEvent.change(screen.getByRole('combobox', { name: 'Innings' }), { target: { value: '2' } });
    const id = screen.getByRole('textbox', { name: 'Player ID' });
    expect(id).toHaveAccessibleDescription('No batters recorded for this innings yet.');
    fireEvent.change(id, { target: { value: 'p9' } });
    expect(screen.getByRole('button', { name: 'Play highlights' })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Fielder ID' })).toBeInTheDocument();
  });
});
