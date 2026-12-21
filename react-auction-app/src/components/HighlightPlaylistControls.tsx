import { useEffect, useId, useState } from 'react';
import { onValue, ref } from 'firebase/database';
import type { BatsmanInnings, HighlightSelection, LiveScore, MatchSquadPlayer, OBSReplayConfig } from '../types/scoring';
import { obsReplaySourceService } from '../services/scoring/obsReplaySourceService';
import { obsHighlightService } from '../services/scoring/obsHighlightService';
import { scoringService } from '../services/scoring';
import { realtimeSync } from '../services/realtimeSync';
import { tenantPath } from '../services/tenantPath';
import { PLAYLIST_OPTIONS } from '../services/highlights/playlistStrategies';
import './HighlightPlaylistControls.css';

const MANUAL = '__manual__';
type Batter = BatsmanInnings | LiveScore['currentBatsmen'][number];
type Loaded<T> = { key: string; items: T[]; error?: string };

/** Live list at a database path, keyed so a stale list is never shown for a new match or innings. */
function useLiveList<T>(path: string | null, read: (value: unknown) => T[], report: (message: string) => void, what: string) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ key: '', items: [] });
  useEffect(() => {
    const db = realtimeSync.getDatabase();
    if (!db || !path) return;
    return onValue(ref(db, tenantPath(path)), snapshot => setLoaded({ key: path, items: read(snapshot.val()) }), error => {
      setLoaded({ key: path, items: [], error: error.message });
      report(`Could not load ${what}: ${error.message}`);
    });
  }, [path, read, report, what]);
  const current = !!path && loaded.key === path;
  return { items: current ? loaded.items : [], loading: !!path && !current && !!realtimeSync.getDatabase(), error: current ? loaded.error : undefined };
}

const readBatsmen = (value: unknown) => Object.values((value || {}) as Record<string, BatsmanInnings>);
const readLineup = (value: unknown) => ((value as { players?: MatchSquadPlayer[] } | null)?.players || []).filter(player => player?.playerId);

export function HighlightPlaylistControls({ matchId, score, config, report }: {
  matchId: string;
  score: LiveScore;
  config?: OBSReplayConfig;
  report: (message: string) => void;
}) {
  const [innings, setInnings] = useState(1);
  const [kind, setKind] = useState<HighlightSelection['kind']>('player');
  const [playerId, setPlayerId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [localConfig, setLocalConfig] = useState<OBSReplayConfig>({ buttons: [] });
  const [fielderChoice, setFielderChoice] = useState('');
  const [fielderId, setFielderId] = useState('');
  const [fielderName, setFielderName] = useState('');
  const titleId = useId();
  useEffect(() => {
    if (config) return;
    return scoringService.subscribeOverlayConfig(value => setLocalConfig(value.obsReplayConfig || { buttons: [] }));
  }, [config]);
  // "All innings" offers batters from both innings.
  const batsmen = useLiveList(`scoring/matches/${matchId}/innings/${innings || 1}/batsmen`, readBatsmen, report, 'highlight players');
  const secondInnings = useLiveList(innings === 0 ? `scoring/matches/${matchId}/innings/2/batsmen` : null, readBatsmen, report, 'highlight players');
  const lineup = useLiveList(score.bowlingTeamId ? `scoring/matches/${matchId}/lineups/${score.bowlingTeamId}` : null, readLineup, report, 'fielders');
  const settings = config || localConfig;
  const run = async (key: string, buttonId: string, started: string, done: string, selection?: HighlightSelection) => {
    setBusy(key);
    try {
      report(started);
      const result = await obsReplaySourceService.executeRelayCommand(matchId, buttonId, selection);
      report(result.success ? done : result.error || 'OBS action failed.');
    } catch (error) { report(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(null); }
  };

  const recorded = innings === 0
    ? [...batsmen.items, ...secondInnings.items].filter((player, index, all) => all.findIndex(other => other.playerId === player.playerId) === index)
    : batsmen.items;
  const players: Batter[] = recorded.length ? recorded
    : innings === score.currentInnings || innings === 0 ? score.allBatsmen || score.currentBatsmen : [];
  const playersLoading = batsmen.loading || secondInnings.loading;
  const isStar = (player: Batter) =>
    player.runs >= (settings.starRuns ?? 50) || player.fours + player.sixes >= (settings.starBoundaries ?? 5);
  // A player picked in another innings is not offered here, so it must not be sent either.
  const chosenPlayer = players.length ? players.some(player => player.playerId === playerId) ? playerId : '' : playerId.trim();

  const fielders = lineup.items.length ? lineup.items.map(player => ({ playerId: player.playerId, playerName: player.playerName }))
    : (score.allBowlers || []).map(player => ({ playerId: player.playerId, playerName: player.playerName }));
  const manualFielder = !fielders.length || fielderChoice === MANUAL;
  const pickedFielder = fielders.find(player => player.playerId === fielderChoice);
  const fielder = manualFielder ? { id: fielderId.trim(), name: fielderName.trim() } : { id: pickedFielder?.playerId || '', name: pickedFielder?.playerName || '' };

  const label = (key: string, idle: string, working: string) => busy === key ? working : idle;
  return <section className="hpc" aria-labelledby={titleId} aria-busy={!!busy || undefined}>
    <h3 id={titleId} className="hpc__title">Normal-speed highlights — middle 5 seconds</h3>
    <div className="hpc__row">
      <label className="hpc__field">Innings
        <select className="hpc__control" value={innings} onChange={e => setInnings(Number(e.target.value))}>
          <option value={1}>First innings</option><option value={2}>Second innings</option><option value={0}>All innings</option>
        </select>
      </label>
      <label className="hpc__field">Playlist
        <select className="hpc__control" value={kind} onChange={e => setKind(e.target.value as HighlightSelection['kind'])}>
          {PLAYLIST_OPTIONS.map(option => <option key={option.kind} value={option.kind}>{option.label}</option>)}
        </select>
      </label>
      {kind === 'player' && (players.length ? <label className="hpc__field">Player
        <select className="hpc__control" value={chosenPlayer} onChange={e => setPlayerId(e.target.value)}>
          <option value="">Select a player</option>
          {players.map(player => <option key={player.playerId} value={player.playerId}>
            {player.playerName}{isStar(player) ? ' (Star)' : ''}
          </option>)}
        </select>
      </label> : <div className="hpc__field">
        <label htmlFor={`${titleId}-player-id`}>Player ID</label>
        <input id={`${titleId}-player-id`} className="hpc__control" value={playerId} onChange={e => setPlayerId(e.target.value)}
          placeholder={playersLoading ? 'Loading players…' : 'Enter player ID'} aria-describedby={`${titleId}-players`} />
        <small id={`${titleId}-players`} className="hpc__hint" role="status">
          {playersLoading ? 'Loading players…' : batsmen.error || secondInnings.error ? 'Players could not be loaded; enter the ID manually.' : 'No batters recorded for this innings yet.'}
        </small>
      </div>)}
    </div>
    <div className="hpc__actions">
      <button type="button" className="hpc__btn hpc__btn--primary" disabled={!!busy || (kind === 'player' && !chosenPlayer)} aria-busy={busy === 'play' || undefined}
        onClick={() => void run('play', '__highlight_play__', 'Starting highlight playlist on OBS…', 'Highlight playlist started; OBS returns live when finished.',
          { kind, innings, ...(kind === 'player' ? { playerId: chosenPlayer } : {}) })}>{label('play', 'Play highlights', 'Starting…')}</button>
      <button type="button" className="hpc__btn" disabled={!!busy} aria-busy={busy === 'over' || undefined}
        onClick={() => void run('over', '__over_break__', 'Selecting InBetweenOver…', 'InBetweenOver scene selected. Use Go Live to return.')}>
        {label('over', 'InBetweenOver', 'Switching…')}
      </button>
    </div>
    <div className="hpc__actions" role="group" aria-label="Interruption highlights">
      <button type="button" className="hpc__btn" disabled={!!busy} aria-busy={busy === 'start' || undefined}
        onClick={() => void run('start', '__interruption_start__', 'Starting interruption highlights…',
          'Interruption package on air: franchise intro, highlights, best catches and spells with live marquee.')}>
        {label('start', 'Start interruption highlights', 'Starting…')}
      </button>
      <button type="button" className="hpc__btn" disabled={!!busy} aria-busy={busy === 'stop' || undefined}
        onClick={() => void run('stop', '__interruption_stop__', 'Returning live…', 'Interruption highlights stopped.')}>
        {label('stop', 'Stop interruption highlights', 'Returning live…')}
      </button>
    </div>
    <details className="hpc__more">
      <summary>Mark brilliant fielding now</summary>
      <div className="hpc__row">
        {fielders.length > 0 && <label className="hpc__field">Fielder
          <select className="hpc__control" value={fielderChoice} onChange={e => setFielderChoice(e.target.value)}>
            <option value="">Select a fielder</option>
            {fielders.map(player => <option key={player.playerId} value={player.playerId}>{player.playerName}</option>)}
            <option value={MANUAL}>Someone else (enter manually)</option>
          </select>
        </label>}
        {manualFielder && <>
          <label className="hpc__field">Fielder ID <input className="hpc__control" value={fielderId} onChange={e => setFielderId(e.target.value)} /></label>
          <label className="hpc__field">Fielder name <input className="hpc__control" value={fielderName} onChange={e => setFielderName(e.target.value)} /></label>
        </>}
      </div>
      <button type="button" className="hpc__btn" disabled={!!busy || !fielder.id || !fielder.name} aria-busy={busy === 'fielding' || undefined} onClick={async () => {
        setBusy('fielding');
        try {
          await obsHighlightService.markFielding(tenantPath('scoring'), matchId, score, fielder.id, fielder.name);
          report('Fielding capture queued. Check the connected OBS dock for save confirmation.');
        } catch (error) { report(error instanceof Error ? error.message : String(error)); }
        finally { setBusy(null); }
      }}>{label('fielding', 'Save brilliant fielding', 'Saving…')}</button>
    </details>
  </section>;
}
