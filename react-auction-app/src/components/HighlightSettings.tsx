import type { OBSReplayConfig } from '../types/scoring';
import { CRICKET_PLAYER_HIGHLIGHTS_SCENE } from '../services/obsStreamingPresetService';

export function HighlightSettings({ config, onChange }: {
  config: OBSReplayConfig;
  onChange: (changes: Partial<OBSReplayConfig>) => void;
}) {
  return <details>
    <summary>Advanced highlights and over breaks</summary>
    <p>Run Match Setup after enabling highlights or changing scenes. Keep the OBS helper loaded.</p>
    <label><input type="checkbox" checked={!!config.automaticHighlights} onChange={e => onChange({ automaticHighlights: e.target.checked })} /> Automatically save every boundary and wicket</label>
    <div><label>Star batting runs <input type="number" min={1} max={999} value={config.starRuns ?? 50} onChange={e => onChange({ starRuns: Math.max(1, Math.min(999, Number(e.target.value) || 50)) })} /></label></div>
    <div><label>Star batting boundaries <input type="number" min={1} max={99} value={config.starBoundaries ?? 5} onChange={e => onChange({ starBoundaries: Math.max(1, Math.min(99, Number(e.target.value) || 5)) })} /></label></div>
    <p>A player qualifies at either threshold. Operators can select any player manually.</p>
    <div><label>Highlight scene <input value={config.highlightSceneName || CRICKET_PLAYER_HIGHLIGHTS_SCENE} onChange={e => onChange({ highlightSceneName: e.target.value })} /></label></div>
    <div><label>Over-break scene <input value={config.overBreakSceneName || 'InBetweenOver'} onChange={e => onChange({ overBreakSceneName: e.target.value })} /></label></div>
    <div><label>Over-break mode <select value={config.overBreakMode || 'off'} onChange={e => onChange({ overBreakMode: e.target.value as OBSReplayConfig['overBreakMode'] })}>
      <option value="off">Off</option>
      <option value="timer">Automatic; return live after timer</option>
      <option value="next_delivery">Automatic; return live on next delivery</option>
      <option value="manual">Operator-triggered only</option>
    </select></label></div>
    <div><label>Return-live timer (seconds) <input type="number" min={1} max={300} value={config.overBreakSeconds ?? 10} onChange={e => onChange({ overBreakSeconds: Math.max(1, Math.min(300, Number(e.target.value) || 10)) })} /></label></div>
    <div><label>Over-break scoreboard animation <select value={config.overBreakOverlay || 'bowler'} onChange={e => onChange({ overBreakOverlay: e.target.value as OBSReplayConfig['overBreakOverlay'] })}>
      <option value="bowler">Bowler</option>
      <option value="full_scorecard">Full scorecard</option>
      <option value="match_summary">Match summary</option>
    </select></label></div>
  </details>;
}
