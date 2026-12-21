import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { getApps, initializeApp } from 'firebase/app';
import { onValue, ref } from 'firebase/database';
import type { HighlightManagementConfig, InterruptionShowState } from '../types/highlights';
import type { LiveScore, MatchSetup } from '../types/scoring';
import { HighlightRepository } from '../services/highlights/highlightRepository';
import { buildInterruptionMarquee, isLogoScreenVisible } from '../services/highlights/interruptionMarquee';
import { openDatabase } from '../services/firebaseEnv';
import { tenantPath } from '../services/tenantPath';
import { useBroadcastOverlaySurface } from '../hooks/useBroadcastOverlaySurface';
import './ScoreOBSInterruptionPage.css';

const FB_CONFIG = {
  apiKey: 'AIzaSyBazxXTsWddS3r_i-0VhUaC2QqknheEzpQ',
  authDomain: 'e-auction-store.firebaseapp.com',
  databaseURL: 'https://e-auction-store-default-rtdb.asia-southeast1.firebasedatabase.app/',
  projectId: 'e-auction-store',
  storageBucket: 'e-auction-store.firebasestorage.app',
  appId: '1:830797180032:web:a0f0a92678ecc36fedca65',
};
const APP_NAME = 'score-obs';
const db = openDatabase(getApps().find(app => app.name === APP_NAME) ?? initializeApp(FB_CONFIG, APP_NAME));

/** OBS browser source for the rain/interruption scene: animated franchise intro plus live match marquee. */
export default function ScoreOBSInterruptionPage() {
  useBroadcastOverlaySurface();
  const repository = useMemo(() => new HighlightRepository(db, tenantPath('scoring')), []);
  const urlMatchId = useMemo(() => new URLSearchParams(window.location.search).get('matchId'), []);
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [show, setShow] = useState<InterruptionShowState | null>(null);
  const [match, setMatch] = useState<{ setup: MatchSetup | null; live: LiveScore | null }>({ setup: null, live: null });
  const [config, setConfig] = useState<HighlightManagementConfig | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const matchId = urlMatchId || activeMatchId;

  useEffect(() => {
    if (urlMatchId) return;
    return onValue(ref(db, `${repository.basePath}/activeMatch/matchId`), snapshot => setActiveMatchId(snapshot.val() as string | null));
  }, [repository, urlMatchId]);
  useEffect(() => repository.subscribeConfig(setConfig, error => console.error('[InterruptionOverlay]', error)), [repository]);
  useEffect(() => {
    if (!matchId) return;
    const stopShow = repository.subscribeShow(matchId, setShow, error => console.error('[InterruptionOverlay]', error));
    const stopMatch = repository.subscribeMatch(matchId, setMatch, error => console.error('[InterruptionOverlay]', error));
    return () => { stopShow(); stopMatch(); };
  }, [repository, matchId]);
  useEffect(() => {
    if (!show?.active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [show?.active]);

  if (!show?.active || show.matchId !== matchId || match.setup?.id !== matchId || !config) return null;
  const setup = match.setup;
  const team = show.teamId === setup.teamB.id ? setup.teamB : setup.teamA;
  const intro = config.franchiseIntros[team.id];
  const logo = intro?.logoUrl || team.brandLogoUrl || team.logoUrl;
  // Unset values fall back to the --franchise-intro-* theme tokens in ScoreOBSInterruptionPage.css.
  const style = {
    '--hms-primary': intro?.primaryColor || team.primaryColor || undefined,
    '--hms-accent': intro?.secondaryColor || undefined,
    '--hms-marquee-seconds': `${config.interruption.marqueeSpeedSeconds}s`,
  } as CSSProperties;
  const items = config.interruption.marqueeEnabled ? buildInterruptionMarquee(setup, match.live, config.interruption.marqueeMessage) : [];

  return <div className="obs-interruption" style={style}>
    {isLogoScreenVisible(show, now) && <div className={`obs-interruption__intro obs-interruption__intro--${intro?.animation || 'zoom'}`} role="img" aria-label={`${team.name} intro`}>
      <div className="obs-interruption__rays" />
      <div className="obs-interruption__logo">{logo ? <img src={logo} alt="" /> : <span>{team.name.slice(0, 2).toUpperCase()}</span>}</div>
      <h1 className="obs-interruption__team">{team.name}</h1>
      <p className="obs-interruption__reason">{show.reason}</p>
    </div>}
    {items.length > 0 && <div className="obs-interruption__marquee" aria-live="polite">
      <span className="obs-interruption__badge">{show.reason || 'MATCH UPDATE'}</span>
      <div className="obs-interruption__track">
        <div className="obs-interruption__items">
          {[...items, ...items].map((item, index) => <span key={`${index}-${item}`} aria-hidden={index >= items.length}>{item}</span>)}
        </div>
      </div>
    </div>}
  </div>;
}
