import type { HighlightPlaylistKind, InterruptionPlaylistKind } from '../../types/highlights';
import type { DismissalType, HighlightCapture, HighlightSelection } from '../../types/scoring';

export interface PlaylistContext {
  selection: HighlightSelection;
  /** Bowler wickets needed for a "best spell". */
  bestSpellWickets: number;
}

/** Strategy pattern: each playlist kind owns its selection rule. */
export interface HighlightPlaylistStrategy {
  readonly kind: HighlightPlaylistKind;
  readonly label: string;
  select(captures: HighlightCapture[], context: PlaylistContext): HighlightCapture[];
}

const BOUNDARIES = new Set<HighlightCapture['type']>(['four', 'six']);
const BOWLER_CREDITED = new Set<DismissalType>(['bowled', 'caught', 'caught_and_bowled', 'lbw', 'stumped', 'hit_wicket']);

const predicate = (kind: HighlightPlaylistKind, label: string, test: (capture: HighlightCapture, context: PlaylistContext) => boolean): HighlightPlaylistStrategy => ({
  kind, label, select: (captures, context) => captures.filter(capture => test(capture, context)),
});

const bestSpells: HighlightPlaylistStrategy = {
  kind: 'best_spells',
  label: 'Best spells',
  select(captures, { bestSpellWickets }) {
    const credited = captures.filter(capture => capture.type === 'wicket' && !!capture.bowlerId
      && (!capture.dismissal || BOWLER_CREDITED.has(capture.dismissal)));
    const wickets = new Map<string, number>();
    for (const capture of credited) {
      const key = `${capture.innings}:${capture.bowlerId}`;
      wickets.set(key, (wickets.get(key) || 0) + 1);
    }
    return credited.filter(capture => (wickets.get(`${capture.innings}:${capture.bowlerId}`) || 0) >= bestSpellWickets);
  },
};

const STRATEGIES: Record<HighlightPlaylistKind, HighlightPlaylistStrategy> = {
  player: predicate('player', 'Player boundaries', (capture, { selection }) => BOUNDARIES.has(capture.type) && capture.playerId === selection.playerId),
  batting: predicate('batting', 'Team batting, wickets and run outs', capture => BOUNDARIES.has(capture.type) || capture.type === 'wicket'),
  bowling: predicate('bowling', 'Team bowling and fielding', capture => capture.type === 'wicket' || capture.type === 'fielding'),
  best_catches: predicate('best_catches', 'Best catches', capture => !!capture.brilliantCatch),
  best_fielding: predicate('best_fielding', 'Best fielding', capture => !!capture.brilliantFielding),
  best_spells: bestSpells,
  match: predicate('match', 'Match highlights', () => true),
};

export function getPlaylistStrategy(kind: HighlightPlaylistKind): HighlightPlaylistStrategy {
  const strategy = STRATEGIES[kind];
  if (!strategy) throw new Error(`Unknown highlight playlist: ${kind}`);
  return strategy;
}

export const PLAYLIST_OPTIONS = Object.values(STRATEGIES).map(({ kind, label }) => ({ kind, label }));

/** A clip is playable when its host copy exists or a cloud copy is uploaded. */
export function isPlayable(capture: HighlightCapture): boolean {
  if (capture.status !== 'saved') return false;
  const local = capture.storage?.local;
  const cloud = capture.storage?.cloud;
  return !local || local.status === 'saved' || (cloud?.status === 'uploaded' && !!cloud.path);
}

/** Builds a chronologically ordered playlist from saved, non-undone captures. */
export function buildPlaylist(captures: HighlightCapture[], selection: HighlightSelection, bestSpellWickets = 2): HighlightCapture[] {
  if (selection.kind === 'player' && !selection.playerId) throw new Error('Select a player');
  const candidates = captures
    .filter(isPlayable)
    .filter(capture => !selection.innings || capture.innings === selection.innings)
    .sort((a, b) => a.timestamp - b.timestamp);
  return getPlaylistStrategy(selection.kind).select(candidates, { selection, bestSpellWickets });
}

/** Composite: concatenates several playlists across all innings without repeating clips. */
export function buildInterruptionPackage(captures: HighlightCapture[], kinds: InterruptionPlaylistKind[], bestSpellWickets = 2): HighlightCapture[] {
  const seen = new Set<string>();
  return kinds.flatMap(kind => buildPlaylist(captures, { kind, innings: 0 }, bestSpellWickets))
    .filter(capture => !seen.has(capture.id) && !!seen.add(capture.id));
}
