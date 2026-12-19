import type { InterruptionShowState } from '../../types/highlights';
import type { LiveScore, MatchSetup } from '../../types/scoring';

const teamName = (match: MatchSetup, id?: string) => id === match.teamA.id ? match.teamA.name : id === match.teamB.id ? match.teamB.name : '';

/** Builds marquee items from the current match so viewers stay informed during interruptions. */
export function buildInterruptionMarquee(match: MatchSetup, score: LiveScore | null | undefined, message = ''): string[] {
  const items: string[] = [];
  if (match.interruption) items.push(`Match ${match.interruption.kind} — ${match.interruption.reason}`);
  if (score) {
    const batting = teamName(match, score.battingTeamId) || 'Batting side';
    items.push(`${batting} ${score.runs}/${score.wickets} (${score.overs} ov) · RR ${score.runRate.toFixed(2)}`);
    if (score.target) {
      const need = Math.max(0, score.target - score.runs);
      items.push(`Target ${score.target} · Need ${need}${score.requiredRate ? ` · RRR ${score.requiredRate.toFixed(2)}` : ''}`);
    }
    for (const batsman of score.currentBatsmen || []) {
      if (batsman?.playerName) items.push(`${batsman.playerName} ${batsman.runs} (${batsman.balls})${batsman.isOnStrike ? '*' : ''}`);
    }
    if (score.currentBowler?.playerName) {
      const bowler = score.currentBowler;
      items.push(`${bowler.playerName} ${bowler.wickets}-${bowler.runs} (${bowler.overs})`);
    }
    if (score.partnership?.balls) items.push(`Partnership ${score.partnership.runs} (${score.partnership.balls})`);
  } else {
    items.push(`${match.teamA.name} vs ${match.teamB.name}${match.venue ? ` · ${match.venue}` : ''}`);
  }
  if (message.trim()) items.push(message.trim());
  return items;
}

/** The animated logo screen covers the intro window, or stays up while no clips exist; intro videos replace it. */
export function isLogoScreenVisible(show: InterruptionShowState | null, now: number): boolean {
  if (!show?.active || show.hasIntroVideo) return false;
  return show.clipCount === 0 || now - show.startedAt < show.introSeconds * 1000;
}
