import { useEffect, useState } from 'react';
import { onValue, ref } from 'firebase/database';
import type { BatsmanInnings, HighlightSelection, LiveScore, OBSReplayConfig } from '../types/scoring';
import { obsReplaySourceService } from '../services/scoring/obsReplaySourceService';
import { obsHighlightService } from '../services/scoring/obsHighlightService';
import { scoringService } from '../services/scoring';
import { realtimeSync } from '../services/realtimeSync';
import { tenantPath } from '../services/tenantPath';
import { PLAYLIST_OPTIONS } from '../services/highlights/playlistStrategies';

export function HighlightPlaylistControls({ matchId, score, config, report }: {
  matchId: string;
  score: LiveScore;
  config?: OBSReplayConfig;
  report: (message: string) => void;
}) {
  const [innings, setInnings] = useState(1);
  const [kind, setKind] = useState<HighlightSelection['kind']>('player');
  const [playerId, setPlayerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedPlayers, setSavedPlayers] = useState<BatsmanInnings[]>([]);
  const [localConfig, setLocalConfig] = useState<OBSReplayConfig>({ buttons: [] });
  const [fielderId, setFielderId] = useState('');
  const [fielderName, setFielderName] = useState('');
  useEffect(() => {
    if (config) return;
    return scoringService.subscribeOverlayConfig(value => setLocalConfig(value.obsReplayConfig || { buttons: [] }));
  }, [config]);
  useEffect(() => {
    const db = realtimeSync.getDatabase();
    setSavedPlayers([]);
    if (!db) return;
    return onValue(ref(db, tenantPath(`scoring/matches/${matchId}/innings/${innings}/batsmen`)), snapshot => {
      setSavedPlayers(Object.values(snapshot.val() || {}));
    }, error => report(`Could not load highlight players: ${error.message}`));
  }, [matchId, innings, report]);
  const settings = config || localConfig;
  const run = async (buttonId: string, started: string, done: string, selection?: HighlightSelection) => {
    setBusy(true);
    try {
      report(started);
      const result = await obsReplaySourceService.executeRelayCommand(matchId, buttonId, selection);
      report(result.success ? done : result.error || 'OBS action failed.');
    } catch (error) { report(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const players = savedPlayers.length ? savedPlayers : innings === score.currentInnings ? score.allBatsmen || score.currentBatsmen : [];
  return <div>
    <strong>Normal-speed highlights — middle 5 seconds</strong>
    <label>Innings <select value={innings} onChange={e => setInnings(Number(e.target.value))}>
      <option value={1}>First innings</option><option value={2}>Second innings</option><option value={0}>All innings</option>
    </select></label>
    <label>Playlist <select value={kind} onChange={e => setKind(e.target.value as HighlightSelection['kind'])}>
      {PLAYLIST_OPTIONS.map(option => <option key={option.kind} value={option.kind}>{option.label}</option>)}
    </select></label>
    {kind === 'player' && <label>Player <input list={`highlight-players-${matchId}`} value={playerId} onChange={e => setPlayerId(e.target.value)} placeholder="Select or enter player ID" />
      <datalist id={`highlight-players-${matchId}`}>{players.map(player => <option key={player.playerId} value={player.playerId}>
        {player.playerName}{player.runs >= (settings.starRuns ?? 50) || player.fours + player.sixes >= (settings.starBoundaries ?? 5) ? ' (Star)' : ''}
      </option>)}</datalist>
    </label>}
    <button type="button" disabled={busy || (kind === 'player' && !playerId.trim())} onClick={() => void run('__highlight_play__',
      'Starting highlight playlist on OBS…', 'Highlight playlist started; OBS returns live when finished.',
      { kind, innings, ...(kind === 'player' ? { playerId: playerId.trim() } : {}) })}>Play highlights</button>
    <button type="button" disabled={busy} onClick={() => void run('__over_break__', 'Selecting InBetweenOver…', 'InBetweenOver scene selected. Use Go Live to return.')}>InBetweenOver</button>
    <div role="group" aria-label="Interruption highlights">
      <button type="button" disabled={busy} onClick={() => void run('__interruption_start__', 'Starting interruption highlights…',
        'Interruption package on air: franchise intro, highlights, best catches and spells with live marquee.')}>Start interruption highlights</button>
      <button type="button" disabled={busy} onClick={() => void run('__interruption_stop__', 'Returning live…', 'Interruption highlights stopped.')}>Stop interruption highlights</button>
    </div>
    <details><summary>Mark brilliant fielding now</summary>
      <label>Fielder ID <input value={fielderId} onChange={e => setFielderId(e.target.value)} /></label>
      <label>Fielder name <input value={fielderName} onChange={e => setFielderName(e.target.value)} /></label>
      <button type="button" disabled={busy || !fielderId.trim() || !fielderName.trim()} onClick={async () => {
        setBusy(true);
        try {
          await obsHighlightService.markFielding(tenantPath('scoring'), matchId, score, fielderId, fielderName);
          report('Fielding capture queued. Check the connected OBS dock for save confirmation.');
        } catch (error) { report(error instanceof Error ? error.message : String(error)); }
        finally { setBusy(false); }
      }}>Save brilliant fielding</button>
    </details>
  </div>;
}
