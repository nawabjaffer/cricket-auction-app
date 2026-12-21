// ============================================================================
// SCORING ADMIN PAGE — /:tenantSlug/cricket/scorer/admin
// Match setup, provider config, ads, overlay branding, animation triggers
// ============================================================================

/* eslint-disable react-refresh/only-export-components -- exports the admin configuration section used by AdminPanel */

import { Fragment, useState, useEffect, useCallback, useMemo, useRef, useId } from 'react';
import { HighlightSettings } from '../components/HighlightSettings';
import { motion, AnimatePresence } from 'framer-motion';
import { get, onValue, ref, set as fbSet } from 'firebase/database';
import { IoAdd, IoTrash, IoSave, IoClose, IoPlay, IoStop, IoTrophy, IoSettings, IoImage, IoFlash, IoVideocam, IoLink, IoDesktop, IoPencil, IoPeople, IoGameController } from 'react-icons/io5';
import { useAdminAuth } from '../hooks/useAdminAuth';
import { useTenantNavigate as useNavigate } from '../hooks/useTenantNavigate';
import { getTenantSlugFromPath } from '../hooks/useTenantNavigate';
import { useLocation } from 'react-router-dom';
import { useInitialData, useAuctionDataLoader } from '../hooks';
import { useTeams, useSoldPlayers } from '../store';
import { tenantPath } from '../services/tenantPath';
import { realtimeSync } from '../services/realtimeSync';
import { scoringService } from '../services/scoring';
import { liveCommentService } from '../services/liveCommentService';
import { cricHeroesMappingService } from '../services/cricHeroesMappingService';
import PreMatchPreviewModal from '../components/PreMatchPreviewModal';
import { initializeSharedOBSProfileService, sharedOBSProfileService } from '../services/sharedOBSProfileService';
import { getActiveTenant } from '../services/tenantPath';
import { cricHeroesReader, isValidCricHeroesUrl } from '../services/scoring/cricHeroesReader';
import type { CricHeroesSnapshot } from '../services/scoring/cricHeroesReader';
import { initializeScoringAdminServices } from '../services/scoring/scoringAdminServices';
import { useCricHeroesSyncAdapter } from '../hooks/useCricHeroesSyncAdapter';
import { uploadFileToStorage } from '../services';
import { HIGHLIGHT_SETTINGS_SECTION_ID, HighlightIntegrationSettings, HighlightManagementPanel } from '../components/HighlightManagementPanel';
import { onlyHighlightConfigChanged, withStoredHighlightConfig } from '../services/highlights/highlightConfig';
import { useHighlightManagementConfig } from '../hooks/useHighlightManagementConfig';
import { unsavedChanges } from '../services/unsavedChanges';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CRICHEROES_EXTENSION } from '../config/cricheroesExtension';
import { CRICKET_REPLAY_SCENE, CRICKET_DRS_MEDIA_INPUT, CRICKET_LIVE_SCENE, obsStreamingPresetService } from '../services/obsStreamingPresetService';
import BroadcastScheduleManager from '../components/AdminPanel/BroadcastScheduleManager';
import { obsConnectionBridgeService, type OBSConnectionBridgePresence } from '../services/obsConnectionBridgeService';
import type { OBSConnectionDiagnostics } from '../services/obsService';
import { DEFAULT_LIVE_COMMENT_SETTINGS, DEFAULT_MVP_WEIGHTS, MATCH_STAGE_LABELS } from '../types/scoring';
import type { MatchSetup, MatchStage, ScoringAd, ScoringOverlayConfig, LiveQuestion, MatchScoringConfig, PreMatchState, ImpactPlayer, TossConfig, MatchLineup, MatchSquadPlayer, TickerConfig, OBSWebSocketConfig, MVPWeights, AnimationConfig, OBSReplayButton, OBSButtonKeySequence, OBSButtonSeriesStep, OBSReplayConfig, TickerStatWidget, SharedOBSProfile, PlayerStatsSequenceItem, LiveCommentSettings } from '../types/scoring';
import type { SoldPlayer } from '../types';
import { DEFAULT_MATCH_SQUAD_OVERLAY_DESIGN, type MatchSquadOverlayDesign } from '../types/matchSquadOverlay';
import { normalizeMatchSquadOverlayDesign } from '../utils/matchSquadOverlayDesign';
import { buildPreMatchSequence } from '../utils/preMatchSequence';
import { belongsToTeam } from '../utils/teamMembership';
import { EMPTY_CRICHEROES_MAPPINGS, normalizeCricHeroesAliasName, normalizeCricHeroesMappings, resolveCricHeroesPlayerAlias } from '../utils/cricHeroesMappings';
import type { CricHeroesNameMappings } from '../utils/cricHeroesMappings';
import { DEFAULT_PLAYER_STATS_SEQUENCE_CONFIG, normalizePlayerStatsSequenceConfig } from '../utils/playerStatsSequence';
import { buildPoolAssignments } from '../utils/pointsTable';
import { getMatchNumbers } from '../utils/publicScoreboard';
import { isScoringAdminTabVisible, type ScoringAdminTabKey } from '../utils/scoringAdminTabs';
import type { MatchScheduleDefaults } from '../types/scoring';

const EMPTY_OBS_REPLAY_CONFIG: OBSReplayConfig = { buttons: [] };
const DEFAULT_OBS_WEBSOCKET_CONFIG: OBSWebSocketConfig = {
  host: 'localhost',
  port: 4455,
  autoReplay: true,
  replayDelaySeconds: 3,
  replayDurationSeconds: 30,
};
import { withScorerAdminChrome } from './withScorerAdminChrome';
import './ScoringAdminPage.css';
import { useMobileScoringOptions } from '../hooks/useMobileScoringOptions';
import { mobileScoringTabVisible } from '../types/mobileStudio';

type Tab = ScoringAdminTabKey;
const prematchSequenceTimers = new Map<string, ReturnType<typeof setTimeout>[]>();

function cancelPreMatchSequence(matchId: string): void {
  prematchSequenceTimers.get(matchId)?.forEach(clearTimeout);
  prematchSequenceTimers.delete(matchId);
}

type CricHeroesSyncState = ReturnType<typeof useCricHeroesSyncAdapter>;
type CricHeroesSelectorConfig = Record<'teamContainers' | 'teamName' | 'teamActive' | 'teamOvers' | 'batterTable' | 'bowlerTable' | 'latestCommentary' | 'fullCommentaryTab' | 'scorecardHead' | 'scorecardWrapper' | 'teamNameAndScore' | 'scorecardOvers' | 'scorecardSelectedTeam' | 'teamRosterRoot' | 'teamRosterHeader', string>;

const DEFAULT_CRICHEROES_SELECTORS: CricHeroesSelectorConfig = {
  teamContainers: '[class*="scoreWrapper"] [class*="teamScoreDetails"]',
  teamName: '[class*="teamName"]',
  teamActive: '[class*="isActive"]',
  teamOvers: '[class*="overSpan"]',
  batterTable: 'table[class*="table"]',
  bowlerTable: 'table[class*="table"]',
  latestCommentary: '[class*="commentary"], [class*="Commentary"] tr, div[class*="commentaryText"]',
  fullCommentaryTab: '[class*="dropdownSWrapper"]',
  scorecardHead: '[class*="scorecardHead"]',
  scorecardWrapper: '[class*="scorecardWrapper"]',
  teamNameAndScore: '[class*="teamNameAndScore"]',
  scorecardOvers: '[class~="over"]',
  scorecardSelectedTeam: '[class*="selectedText"]',
  teamRosterRoot: '.currentTab',
  teamRosterHeader: 'a[href*="/team-profile/"][href*="/members"]',
};
const getCricHeroesNameMappingsKey = () => `cricheroes-name-mappings:${getActiveTenant()}`;

function normalizeCricHeroesName(name: string): string {
  return normalizeCricHeroesAliasName(name);
}

function loadCricHeroesNameMappings(): CricHeroesNameMappings {
  try {
    const parsed = JSON.parse(localStorage.getItem(getCricHeroesNameMappingsKey()) || '{}') as Partial<CricHeroesNameMappings>;
    return normalizeCricHeroesMappings(parsed);
  } catch {
    return EMPTY_CRICHEROES_MAPPINGS;
  }
}

const DEFAULT_OVERLAY_CONFIG: ScoringOverlayConfig = {
  showLiveBadge: true,
  enableBoundaryAnimation: true,
  enableWicketAnimation: true,
  enableDuckOutAnimation: true,
  enableHatTrickAnimation: true,
  enableSixerAnimation: true,
  enableKeyboardShortcuts: true,
  autoOverlayEnabled: true,
  autoOverlayIntervalSeconds: 30,
  liveQuestions: [],
};

function ScoringAdminPageContent({ configurationOnly = false }: { configurationOnly?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const tenantSlug = getTenantSlugFromPath(location.pathname);
  const baseUrl = window.location.origin + (tenantSlug ? `/${tenantSlug}` : '');
  const { isAuthenticated, extendSession } = useAdminAuth();
  const { mobile, options: mobileOptions } = useMobileScoringOptions('cricket');
  const [selectedTab, setActiveTab] = useState<Tab>(() => {
    const requestedTab = new URLSearchParams(location.search).get('tab') as Tab | null;
    return requestedTab && isScoringAdminTabVisible(requestedTab, false) ? requestedTab : 'matches';
  });
  const activeTab = mobile && !mobileScoringTabVisible(selectedTab, mobileOptions) ? 'matches' : selectedTab;
  const cricHeroesSync = useCricHeroesSyncAdapter();

  useInitialData();
  useAuctionDataLoader();

  const allTeams = useTeams();
  const soldPlayers = useSoldPlayers();

  const [scoringReady, setScoringReady] = useState(false);

  // Initialize scoring service
  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const initScoring = async () => {
      try {
        await realtimeSync.ensureInitialized();
        const db = realtimeSync.getDatabase();
        if (!db) throw new Error('Database not available after init');
        initializeScoringAdminServices(db, tenantPath('scoring'));
        if (!cancelled) setScoringReady(true);
      } catch (err) {
        console.warn('[ScoringAdmin] Init failed, retrying:', err);
        if (!cancelled) {
          setScoringReady(false);
          retryTimer = setTimeout(() => {
            void initScoring();
          }, 800);
        }
      }
    };
    void initScoring();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  // Auth check
  useEffect(() => {
    if (!isAuthenticated) navigate('/admin/login');
    const handleActivity = () => extendSession();
    window.addEventListener('click', handleActivity);
    return () => window.removeEventListener('click', handleActivity);
  }, [isAuthenticated, navigate, extendSession]);

  // ── State ──
  const [matches, setMatches] = useState<MatchSetup[]>([]);
  const [cricHeroesNameMappings, setCricHeroesNameMappings] = useState<CricHeroesNameMappings>(loadCricHeroesNameMappings);
  const [ads, setAds] = useState<ScoringAd[]>([]);
  const [overlayConfig, setOverlayConfig] = useState<ScoringOverlayConfig>(DEFAULT_OVERLAY_CONFIG);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  // Tabs unmount their editors; a tab with unsaved edits (e.g. highlight settings) asks before discarding them.
  const [blockedTab, setBlockedTab] = useState<{ tab: Tab; labels: string[] } | null>(null);
  const selectTab = (tab: Tab, after?: () => void) => {
    if (tab === activeTab) { after?.(); return; }
    const labels = unsavedChanges.labels();
    if (labels.length) { setBlockedTab({ tab, labels }); return; }
    setActiveTab(tab);
    after?.();
  };

  // Load data (after scoring service is ready)
  useEffect(() => {
    if (!scoringReady) return;
    const unsubs: (() => void)[] = [];
    try {
      unsubs.push(scoringService.subscribeMatches(setMatches));
      unsubs.push(scoringService.subscribeAds(setAds));
      let lastStoredOverlay: ScoringOverlayConfig | null = null;
      unsubs.push(scoringService.subscribeOverlayConfig((cfg) => {
        // A highlight-settings save must not discard unsaved edits in other OBS settings sections.
        const keepLocalEdits = onlyHighlightConfigChanged(lastStoredOverlay, cfg);
        lastStoredOverlay = cfg;
        setOverlayConfig(current => keepLocalEdits ? withStoredHighlightConfig(current, cfg) : cfg);
      }));
      unsubs.push(cricHeroesMappingService.subscribe(mappings => {
        const nextMappings = mappings || loadCricHeroesNameMappings();
        setCricHeroesNameMappings(nextMappings);
        localStorage.setItem(getCricHeroesNameMappingsKey(), JSON.stringify(nextMappings));
        if (!mappings) void cricHeroesMappingService.save(nextMappings).catch(() => {});
      }));
    } catch { /* service not initialized yet */ }
    return () => unsubs.forEach(u => u());
  }, [scoringReady]);

  const showFeedback = useCallback((msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 3000);
  }, []);

  if (!isAuthenticated) return null;

  if (!scoringReady) {
    return (
      <div className="scoring-admin">
        <div className="scoring-admin__bg" />
        <div className="score-update score-update--loading" style={{ minHeight: '100vh' }}>
          <div className="score-update__spinner" />
          <p>Initializing scoring workspace...</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`scoring-admin${configurationOnly ? ' scoring-admin--configuration' : ''}`}>
      <div className="scoring-admin__bg" />

      {/* Tabs */}
      <nav className="scoring-admin__tabs" aria-label="Scoring admin sections">
        {([
          { key: 'matches', icon: <IoTrophy size={16} />, label: configurationOnly ? 'Match Type' : 'Matches' },
          { key: 'provider', icon: <IoSettings size={16} />, label: 'Providers' },
          { key: 'ads', icon: <IoImage size={16} />, label: 'Ads' },
          { key: 'overlay', icon: <IoPlay size={16} />, label: 'Overlay' },
          { key: 'animations', icon: <IoFlash size={16} />, label: 'Animations' },
          { key: 'prematch', icon: <IoVideocam size={16} />, label: 'Pre-Match' },
          { key: 'ticker', icon: <IoDesktop size={16} />, label: 'Ticker' },
          { key: 'stats', icon: <IoTrophy size={16} />, label: 'Stats' },
          { key: 'obs', icon: <IoLink size={16} />, label: 'OBS Settings' },
          { key: 'highlights', icon: <IoVideocam size={16} />, label: 'Highlights' },
        ] as { key: Tab; icon: React.ReactNode; label: string }[]).filter(tab => isScoringAdminTabVisible(tab.key, configurationOnly) && (!mobile || mobileScoringTabVisible(tab.key, mobileOptions))).map(tab => (
          <button
            key={tab.key}
            type="button"
            className={`scoring-admin__tab ${activeTab === tab.key ? 'active' : ''}`}
            aria-current={activeTab === tab.key ? 'page' : undefined}
            onClick={() => selectTab(tab.key)}
          >
            {tab.icon} {tab.label}
          </button>
        ))}
      </nav>

      {/* Content */}
      <div className="scoring-admin__content">
        {activeTab === 'matches' && (
          <MatchesTab
            settingsOnly={configurationOnly}
            matches={matches}
            teams={allTeams}
            soldPlayers={soldPlayers}
            onFeedback={showFeedback}
            saving={saving}
            setSaving={setSaving}
            navigate={navigate}
            baseUrl={baseUrl}
            config={overlayConfig}
            setConfig={setOverlayConfig}
            sync={cricHeroesSync}
            nameMappings={cricHeroesNameMappings}
            setNameMappings={setCricHeroesNameMappings}
          />
        )}
        {activeTab === 'provider' && (
          <ProviderTab
            matches={matches}
            teams={allTeams}
            soldPlayers={soldPlayers}
            onFeedback={showFeedback}
            sync={cricHeroesSync}
            nameMappings={cricHeroesNameMappings}
            setNameMappings={setCricHeroesNameMappings}
          />
        )}
        {activeTab === 'ads' && (
          <AdsTab
            ads={ads}
            onFeedback={showFeedback}
          />
        )}
        {activeTab === 'overlay' && (
          <OverlayTab
            config={overlayConfig}
            setConfig={setOverlayConfig}
            onFeedback={showFeedback}
          />
        )}
        {activeTab === 'animations' && (
          <AnimationsTab
            config={overlayConfig}
            setConfig={setOverlayConfig}
            onFeedback={showFeedback}
          />
        )}
        {activeTab === 'prematch' && (
          <PreMatchTab
            matches={matches}
            config={overlayConfig}
            setConfig={setOverlayConfig}
            onFeedback={showFeedback}
            soldPlayers={soldPlayers}
          />
        )}
        {activeTab === 'ticker' && (
          <TickerTab
            config={overlayConfig}
            setConfig={setOverlayConfig}
            onFeedback={showFeedback}
          />
        )}
        {activeTab === 'stats' && (
          <StatsTab
            config={overlayConfig}
            setConfig={setOverlayConfig}
            onFeedback={showFeedback}
          />
        )}
        {activeTab === 'obs' && (
          <OBSWebSocketTab
            config={overlayConfig}
            setConfig={setOverlayConfig}
            onFeedback={showFeedback}
            baseUrl={baseUrl}
            teams={allTeams}
          />
        )}
        {activeTab === 'highlights' && (
          <HighlightManagementPanel
            matches={matches}
            onFeedback={showFeedback}
            onOpenSettings={() => selectTab('obs', () => {
              window.setTimeout(() => document.getElementById(HIGHLIGHT_SETTINGS_SECTION_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
            })}
          />
        )}
      </div>

      <ConfirmDialog open={!!blockedTab} title="Discard unsaved changes?" confirmLabel="Discard and switch tab" tone="danger"
        cancelLabel="Stay and save" onCancel={() => setBlockedTab(null)}
        onConfirm={() => { if (blockedTab) setActiveTab(blockedTab.tab); setBlockedTab(null); }}>
        <p>{blockedTab?.labels.join(', ')} {blockedTab?.labels.length === 1 ? 'has' : 'have'} unsaved changes.</p>
        <p>Switching tabs discards them. Choose <strong>Stay and save</strong> to keep editing.</p>
      </ConfirmDialog>

      {/* Feedback toast */}
      <AnimatePresence>
        {feedback && (
          <motion.div
            className="scoring-admin__toast"
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 40 }}
          >
            {feedback}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function MatchTypeAdminSection() {
  return <ScoringAdminPageContent configurationOnly />;
}

export default withScorerAdminChrome(ScoringAdminPageContent, {
  gameType: 'cricket',
  subtitle: 'Match setup, overlays & live controls',
});

// ═══════════════════════════════════════════════════════════════════════════════
// MATCHES TAB
// ═══════════════════════════════════════════════════════════════════════════════

function MatchesTab({ settingsOnly = false, matches, teams, soldPlayers, onFeedback, saving, setSaving, navigate, baseUrl, config, setConfig, sync, nameMappings, setNameMappings }: {
  settingsOnly?: boolean;
  matches: MatchSetup[];
  teams: { id: string; name: string; logoUrl?: string; brandLogoUrl?: string; primaryColor?: string }[];
  soldPlayers: SoldPlayer[];
  onFeedback: (msg: string) => void;
  saving: boolean;
  setSaving: (v: boolean) => void;
  navigate: (to: string) => void;
  baseUrl: string;
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  sync: CricHeroesSyncState;
  nameMappings: CricHeroesNameMappings;
  setNameMappings: React.Dispatch<React.SetStateAction<CricHeroesNameMappings>>;
}) {
  const [poolDraft, setPoolDraft] = useState<NonNullable<ScoringOverlayConfig['pointsTablePools']>>(() => config.pointsTablePools || {
    poolCount: 2,
    teamsPerPool: 4,
    teamAssignments: {},
  });
  useEffect(() => {
    setPoolDraft(config.pointsTablePools || { poolCount: 2, teamsPerPool: 4, teamAssignments: {} });
  }, [config.pointsTablePools]);
  const poolPreview = useMemo(
    () => buildPoolAssignments(teams, poolDraft.poolCount, poolDraft.teamsPerPool, poolDraft.teamAssignments),
    [teams, poolDraft],
  );
  const poolLoads = useMemo(() => poolPreview.poolIds.reduce<Record<string, number>>((loads, poolId) => {
    loads[poolId] = Object.values(poolPreview.assignments).filter(assignedPool => assignedPool === poolId).length;
    return loads;
  }, {}), [poolPreview]);
  const handleSavePools = async () => {
    if (poolPreview.unassignedTeamIds.length > 0) {
      onFeedback(`Pool capacity is short by ${poolPreview.unassignedTeamIds.length} team(s). Increase pools or teams per pool.`);
      return;
    }
    setSaving(true);
    const nextConfig = {
      ...config,
      pointsTablePools: { ...poolDraft, teamAssignments: poolPreview.assignments },
    };
    try {
      await scoringService.saveOverlayConfig(nextConfig);
      setConfig(nextConfig);
      setPoolDraft(nextConfig.pointsTablePools);
      onFeedback('Points table pools saved');
    } catch {
      onFeedback('Failed to save points table pools');
    } finally {
      setSaving(false);
    }
  };
  type MatchListMode = 'time-default' | 'upcoming' | 'not-done' | 'live' | 'completed';
  const formatDateTimeInput = (value: string) => {
    if (!value) return '';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const year = parsed.getFullYear();
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    const hours = String(parsed.getHours()).padStart(2, '0');
    const minutes = String(parsed.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  };
  const localNowInputValue = () => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  };
  const formatMatchDateTime = (value: string) => {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return parsed.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  };
  const getMatchTimeDistance = (value: string) => {
    const parsed = new Date(value).getTime();
    return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : Math.abs(parsed - Date.now());
  };
  const isTimeDefaultMatch = (match: MatchSetup) => {
    if (match.status === 'live') return true;
    if (match.status !== 'scheduled') return false;
    const scheduledAt = new Date(match.date).getTime();
    if (Number.isNaN(scheduledAt)) return false;
    const now = Date.now();
    return scheduledAt >= now - (30 * 60 * 1000) && scheduledAt <= now + (60 * 60 * 1000);
  };

  const scheduleDefaultsKey = `cricket-scoring-admin-schedule-defaults:${getActiveTenant()}`;
  const defaultScheduleSettings: MatchScheduleDefaults = {
    venue: '',
    date: localNowInputValue(),
    maxOvers: 20,
    powerplayOvers: 6,
    powerplayEnabled: true,
    powerplayOversSelected: '1-6',
    stage: 'league',
    gapMinutes: 30,
  };

  const getNextScheduledDate = (baseDate: string | Date, maxOvers: number, gapMinutes: number) => {
    const source = new Date(baseDate);
    const effectiveGap = gapMinutes + Math.max(0, Math.ceil(maxOvers / 6) - 1) * 50;
    const nextDate = new Date(source.getTime() + effectiveGap * 60 * 1000);
    const year = nextDate.getFullYear();
    const month = String(nextDate.getMonth() + 1).padStart(2, '0');
    const day = String(nextDate.getDate()).padStart(2, '0');
    const hours = String(nextDate.getHours()).padStart(2, '0');
    const minutes = String(nextDate.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  };

  const { mobile, options: mobileOptions } = useMobileScoringOptions('cricket');
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [squadMatchId, setSquadMatchId] = useState<string | null>(null);
  const [savedVenues, setSavedVenues] = useState<string[]>([]);
  const [matchListMode, setMatchListMode] = useState<MatchListMode>('time-default');
  const [matchSort, setMatchSort] = useState<'time' | 'number-asc' | 'number-desc'>('number-asc');
  const [interruptionMatch, setInterruptionMatch] = useState<MatchSetup | null>(null);
  const [interruptionKind, setInterruptionKind] = useState<'delayed' | 'postponed' | 'abandoned'>('delayed');
  const [interruptionReason, setInterruptionReason] = useState('Rain');
  const [scheduleDefaults, setScheduleDefaults] = useState<MatchScheduleDefaults>(() => {
    if (config.matchScheduleDefaults) return config.matchScheduleDefaults;
    if (typeof window === 'undefined') return defaultScheduleSettings;
    try {
      const saved = window.localStorage.getItem(scheduleDefaultsKey);
      if (!saved) return defaultScheduleSettings;
      return { ...defaultScheduleSettings, ...JSON.parse(saved) };
    } catch {
      return defaultScheduleSettings;
    }
  });
  useEffect(() => {
    if (config.matchScheduleDefaults) setScheduleDefaults(config.matchScheduleDefaults);
  }, [config.matchScheduleDefaults]);
  const [form, setForm] = useState(() => ({
    teamAId: '', teamBId: '',
    venue: scheduleDefaults.venue,
    date: getNextScheduledDate(scheduleDefaults.date, scheduleDefaults.maxOvers, scheduleDefaults.gapMinutes),
    maxOvers: scheduleDefaults.maxOvers,
    powerplayOvers: scheduleDefaults.powerplayOvers,
    powerplayEnabled: scheduleDefaults.powerplayEnabled,
    powerplayOversSelected: scheduleDefaults.powerplayOversSelected,
    stage: scheduleDefaults.stage,
  }));
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [syncMatchId, setSyncMatchId] = useState<string | null>(null);
  const singleOverlayMode = !!config.singleOverlayMode;

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(scheduleDefaultsKey, JSON.stringify(scheduleDefaults));
    }
  }, [scheduleDefaults, scheduleDefaultsKey]);

  useEffect(() => {
    try {
      const unsub = scoringService.subscribeActiveMatch(setActiveMatchId);
      return unsub;
    } catch {
      return () => {};
    }
  }, []);

  useEffect(() => {
    if (syncMatchId && matches.some(match => match.id === syncMatchId)) return;
    const activeMatch = matches.find(match => match.id === activeMatchId);
    const liveMatch = activeMatch || matches.find(match => match.status === 'live');
    setSyncMatchId(liveMatch?.id || null);
  }, [activeMatchId, matches, syncMatchId]);

  const resetForm = () => {
    const nextDate = getNextScheduledDate(scheduleDefaults.date, scheduleDefaults.maxOvers, scheduleDefaults.gapMinutes);
    setForm({
      teamAId: '',
      teamBId: '',
      venue: scheduleDefaults.venue,
      date: nextDate,
      maxOvers: scheduleDefaults.maxOvers,
      powerplayOvers: scheduleDefaults.powerplayOvers,
      powerplayEnabled: scheduleDefaults.powerplayEnabled,
      powerplayOversSelected: scheduleDefaults.powerplayOversSelected,
      stage: scheduleDefaults.stage,
    });
    setEditId(null);
    setShowForm(false);
  };

  useEffect(() => {
    const loadVenues = async () => {
      try {
        const venues = await scoringService.getSavedVenues();
        setSavedVenues(venues);
      } catch {
        setSavedVenues([]);
      }
    };
    loadVenues();
  }, []);

  useEffect(() => {
    const fromMatches = matches.map(m => m.venue?.trim()).filter(Boolean) as string[];
    if (fromMatches.length === 0) return;
    setSavedVenues(prev => Array.from(new Set([...prev, ...fromMatches])).sort((a, b) => a.localeCompare(b)));
  }, [matches]);

  const handleSave = async () => {
    if (!form.teamAId || !form.teamBId || !form.venue || !form.date) {
      onFeedback('Please fill all required fields');
      return;
    }
    setSaving(true);
    try {
      const teamA = teams.find(t => t.id === form.teamAId);
      const teamB = teams.find(t => t.id === form.teamBId);
      if (!teamA || !teamB) { onFeedback('Invalid teams'); return; }

      const matchId = editId || `match_${Date.now()}`;
      const match: MatchSetup = {
        id: matchId,
        teamA: { id: teamA.id, name: teamA.name, logoUrl: teamA.brandLogoUrl || teamA.logoUrl, brandLogoUrl: teamA.brandLogoUrl, primaryColor: teamA.primaryColor },
        teamB: { id: teamB.id, name: teamB.name, logoUrl: teamB.brandLogoUrl || teamB.logoUrl, brandLogoUrl: teamB.brandLogoUrl, primaryColor: teamB.primaryColor },
        venue: form.venue,
        date: new Date(form.date).toISOString(),
        maxOvers: form.maxOvers,
        powerplayOvers: form.powerplayOvers,
        powerplayEnabled: form.powerplayEnabled,
        powerplayOversSelected: form.powerplayOversSelected,
        stage: form.stage,
        status: 'scheduled',
        createdAt: editId ? (matches.find(m => m.id === editId)?.createdAt ?? Date.now()) : Date.now(),
        updatedAt: Date.now(),
      };
      await scoringService.createMatch(match);
      await scoringService.saveVenue(form.venue);
      const mergedVenues = Array.from(new Set([...savedVenues, form.venue.trim()].filter(Boolean))).sort((a, b) => a.localeCompare(b));
      setSavedVenues(mergedVenues);

      const nextDate = getNextScheduledDate(form.date, form.maxOvers, scheduleDefaults.gapMinutes);
      const nextDefaults: MatchScheduleDefaults = {
        ...scheduleDefaults,
        venue: form.venue,
        date: nextDate,
        maxOvers: form.maxOvers,
        powerplayOvers: form.powerplayOvers,
        powerplayEnabled: form.powerplayEnabled,
        powerplayOversSelected: form.powerplayOversSelected,
        stage: form.stage,
      };
      setScheduleDefaults(nextDefaults);
      await scoringService.saveMatchScheduleDefaults(nextDefaults);
      setForm({
        teamAId: '',
        teamBId: '',
        venue: nextDefaults.venue,
        date: nextDefaults.date,
        maxOvers: nextDefaults.maxOvers,
        powerplayOvers: nextDefaults.powerplayOvers,
        powerplayEnabled: nextDefaults.powerplayEnabled,
        powerplayOversSelected: nextDefaults.powerplayOversSelected,
        stage: nextDefaults.stage,
      });

      onFeedback(editId ? 'Match updated' : 'Match created');
      setEditId(null);
      setShowForm(false);
    } catch (err) {
      onFeedback(`Failed to save match: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (match: MatchSetup) => {
    setForm({
      teamAId: match.teamA.id,
      teamBId: match.teamB.id,
      venue: match.venue,
      date: formatDateTimeInput(match.date),
      maxOvers: match.maxOvers,
      powerplayOvers: match.powerplayOvers || (match.maxOvers <= 20 ? 6 : 10),
      powerplayEnabled: match.powerplayEnabled ?? true,
      powerplayOversSelected: match.powerplayOversSelected || `1-${match.powerplayOvers || (match.maxOvers <= 20 ? 6 : 10)}`,
      stage: match.stage || 'league',
    });
    setEditId(match.id);
    setShowForm(true);
  };

  const handleDelete = async (matchId: string) => {
    if (!confirm('Delete this match and all associated data?')) return;
    try {
      cancelPreMatchSequence(matchId);
      await scoringService.deleteMatch(matchId);
      onFeedback('Match deleted');
    } catch {
      onFeedback('Failed to delete match');
    }
  };

  const handleStatusChange = async (matchId: string, status: MatchSetup['status']) => {
    try {
      // Prevent ending match until both innings are completed
      if (status === 'completed') {
        const inn1 = await scoringService.getInnings(matchId, 1);
        const inn2 = await scoringService.getInnings(matchId, 2);
        if (!inn1 || !inn2) {
          onFeedback('Cannot end match: both innings must be completed first');
          return;
        }
        if (!inn1.isCompleted || !inn2.isCompleted) {
          onFeedback('Cannot end match: both innings must be completed first');
          return;
        }
      }

      cancelPreMatchSequence(matchId);
      await scoringService.updateMatch(matchId, { status });

      // When starting a match, auto-populate default squads and run prematch ceremony
      if (status === 'live') {
        const match = matches.find(m => m.id === matchId);
        if (match) {
          // Auto-populate default playing 11 from sold players if no lineup exists
          const existingA = await scoringService.getLineup(matchId, match.teamA.id);
          const existingB = await scoringService.getLineup(matchId, match.teamB.id);

          if (!existingA || existingA.players.length === 0) {
            const teamAPlayers = soldPlayers
              .filter(player => belongsToTeam(player, match.teamA))
              .slice(0, 11)
              .map((p, i) => ({
                playerId: p.id,
                playerName: p.name,
                role: p.role || 'Unknown',
                imageUrl: p.imageUrl,
                auctionPrice: p.soldAmount,
                battingOrder: i + 1,
              }));
            if (teamAPlayers.length > 0) {
              await scoringService.saveLineup(matchId, { matchId, teamId: match.teamA.id, players: teamAPlayers });
            }
          }

          if (!existingB || existingB.players.length === 0) {
            const teamBPlayers = soldPlayers
              .filter(player => belongsToTeam(player, match.teamB))
              .slice(0, 11)
              .map((p, i) => ({
                playerId: p.id,
                playerName: p.name,
                role: p.role || 'Unknown',
                imageUrl: p.imageUrl,
                auctionPrice: p.soldAmount,
                battingOrder: i + 1,
              }));
            if (teamBPlayers.length > 0) {
              await scoringService.saveLineup(matchId, { matchId, teamId: match.teamB.id, players: teamBPlayers });
            }
          }

          // Build full prematch state with toss info from match setup
          const savedPreMatchState = await scoringService.getPreMatchState(matchId);
          const db = realtimeSync.getDatabase();
          const designSnapshot = db
            ? await get(ref(db, tenantPath('scorecardDesigner/cricket/squadOverlayDesign')))
            : null;
          const squadDesign = normalizeMatchSquadOverlayDesign(designSnapshot?.val());
          const savedRevealConfig = savedPreMatchState?.squadRevealConfig;
          const revealConfig = {
            autoReveal: savedRevealConfig?.autoReveal ?? true,
            delayAfterTossSeconds: squadDesign.delayAfterTossMs / 1000,
            playerRevealIntervalMs: squadDesign.playerRevealIntervalMs,
          };
          const tossResult = match.tossWonBy && match.tossElected ? {
            wonBy: match.tossWonBy,
            elected: match.tossElected,
            coinSide: 'heads' as const,
          } : undefined;

          const hasToss = Boolean(tossResult);
          const impactPlayers = savedPreMatchState?.impactPlayers || { teamA: [], teamB: [] };
          const sequence = buildPreMatchSequence(squadDesign, {
            hasToss,
            hasImpactPlayers: impactPlayers.teamA.length > 0 || impactPlayers.teamB.length > 0,
            playerCount: 11,
            playerRevealIntervalMs: revealConfig.autoReveal ? revealConfig.playerRevealIntervalMs : 0,
          });
          const fullPreMatchState: PreMatchState = {
            matchId,
            phase: sequence[0]?.phase || 'match_ready',
            tossResult,
            squadRevealConfig: revealConfig,
            impactPlayers,
            revealedPlayersTeamA: [],
            revealedPlayersTeamB: [],
            lastUpdated: Date.now(),
          };

          // Save full prematch state so all overlay components have proper data
          await scoringService.savePreMatchState(matchId, fullPreMatchState);

          const transitions = sequence.slice(1);
          const timers = transitions.map((step, index) => setTimeout(async () => {
            if (!prematchSequenceTimers.has(matchId)) return;
            try {
              await scoringService.updatePreMatchPhase(matchId, step.phase);
            } catch { /* ignore if match ended */ }
            if (index === transitions.length - 1) prematchSequenceTimers.delete(matchId);
          }, step.atMs));
          if (timers.length) prematchSequenceTimers.set(matchId, timers);
        }
      }
      onFeedback(`Match status: ${status}`);
    } catch {
      onFeedback('Failed to update status');
    }
  };

  const handleStart = async (matchId: string) => {
    setSyncMatchId(matchId);
    await handleStatusChange(matchId, 'live');
    if (singleOverlayMode) {
      try {
        await scoringService.setActiveMatch(matchId);
      } catch {
        onFeedback('Started match, but failed to set it as the active overlay match');
      }
    }
  };

  const handleStartNext = async () => {
    const next = [...matches]
      .filter(m => m.status === 'scheduled' && !m.interruption)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())[0];
    if (!next) { onFeedback('No upcoming scheduled match to start'); return; }
    await handleStart(next.id);
  };

  const handleEndSession = async () => {
    try {
      await scoringService.setActiveMatch(null);
      onFeedback('Session ended — universal link now shows no active match');
    } catch {
      onFeedback('Failed to end session');
    }
  };

  const filteredMatches = useMemo(() => {
    if (matchListMode === 'live') {
      return [...matches]
        .filter(match => match.status === 'live')
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    }

    if (matchListMode === 'completed') {
      return [...matches]
        .filter(match => match.status === 'completed' || match.status === 'abandoned')
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }

    if (matchListMode === 'upcoming') {
      return [...matches]
        .filter(match => match.status === 'scheduled')
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    }

    if (matchListMode === 'not-done') {
      return [...matches]
        .filter(match => match.status !== 'completed' && match.status !== 'abandoned')
        .sort((a, b) => {
          if (a.status === 'live' && b.status !== 'live') return -1;
          if (b.status === 'live' && a.status !== 'live') return 1;
          return new Date(a.date).getTime() - new Date(b.date).getTime();
        });
    }

    return [...matches]
      .filter(match => isTimeDefaultMatch(match))
      .sort((a, b) => {
        if (a.status === 'live' && b.status !== 'live') return -1;
        if (b.status === 'live' && a.status !== 'live') return 1;
        return getMatchTimeDistance(a.date) - getMatchTimeDistance(b.date);
      });
  }, [matchListMode, matches]);
  const matchNumbers = getMatchNumbers(matches);
  const visibleMatches = matchSort === 'time' ? filteredMatches : [...filteredMatches].sort((left, right) =>
    ((matchNumbers.get(left.id) ?? 0) - (matchNumbers.get(right.id) ?? 0)) * (matchSort === 'number-desc' ? -1 : 1));
    const syncMatch = matches.find(match => match.id === syncMatchId);
  const [syncProvider, setSyncProvider] = useState<MatchScoringConfig['provider'] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSyncProvider(null);
    if (!syncMatchId) return () => { cancelled = true; };
    void scoringService.getMatchConfig(syncMatchId).then(config => {
      if (!cancelled) setSyncProvider(config?.provider || 'manual');
    }).catch(() => {
      if (!cancelled) setSyncProvider('manual');
    });
    return () => { cancelled = true; };
  }, [syncMatchId]);

  return (
    <div className="scoring-admin__section scoring-admin__section--prematch">
      {!settingsOnly && <>
      <div className="scoring-admin__section-header">
        <h2>Matches</h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', marginLeft: 'auto' }}>
          <select
            className="scoring-admin__select"
            value={matchListMode}
            onChange={e => setMatchListMode(e.target.value as MatchListMode)}
            style={{ minWidth: 170 }}
          >
            <option value="time-default">Time Default</option>
            <option value="upcoming">Upcoming</option>
            <option value="not-done">Not Done</option>
            <option value="live">Live</option>
            <option value="completed">Completed</option>
          </select>
          <select className="scoring-admin__select" aria-label="Sort matches" value={matchSort} onChange={event => setMatchSort(event.target.value as typeof matchSort)}>
            <option value="number-asc">Match number: ascending</option>
            <option value="number-desc">Match number: descending</option>
            <option value="time">Scheduled time</option>
          </select>
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={() => setShowForm(!showForm)}>
            <IoAdd size={16} /> {showForm ? 'Cancel' : 'New Match'}
          </button>
        </div>
      </div>

      {singleOverlayMode && (!mobile || mobileOptions.broadcast) && (
        <div className="scoring-admin__form-card" style={{ marginBottom: '1rem' }}>
          <strong>🔗 Single Overlay Mode is ON</strong> — use the <strong>Quick Actions</strong> bar above for the universal Overlay/Scorer/Dock links. Toggle this mode from Admin → Streaming tab.
          {activeMatchId ? (
            <>
              <p className="scoring-admin__hint">
                Active match: <strong>{matches.find(m => m.id === activeMatchId)?.teamA.name} vs {matches.find(m => m.id === activeMatchId)?.teamB.name}</strong>
                {' '}({matches.find(m => m.id === activeMatchId)?.status})
              </p>
              <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--warning" onClick={handleEndSession}>
                End Session (Clear Active Match)
              </button>
            </>
          ) : (
            <p className="scoring-admin__hint">No match is currently active — click Start on a match below.</p>
          )}
        </div>
      )}
      </>}

      {settingsOnly && <>
      <h2>Match Type</h2>
      <BroadcastScheduleManager />
      <div className="scoring-admin__form-card" style={{ marginBottom: '1rem' }}>
        <div className="scoring-admin__section-header" style={{ marginBottom: '0.75rem' }}>
          <h3>Points Table Pools</h3>
          <button
            type="button"
            className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--primary"
            onClick={() => void handleSavePools()}
            disabled={saving || teams.length === 0 || poolPreview.unassignedTeamIds.length > 0}
          >
            <IoSave size={14} /> Save Pools
          </button>
        </div>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label htmlFor="points-pool-count">Number of Pools</label>
            <input
              id="points-pool-count"
              type="number"
              min={1}
              max={16}
              value={poolDraft.poolCount}
              onChange={event => setPoolDraft(current => ({
                ...current,
                poolCount: Math.min(16, Math.max(1, Number(event.target.value) || 1)),
              }))}
              className="scoring-admin__input"
            />
          </div>
          <div className="scoring-admin__field">
            <label htmlFor="points-pool-capacity">Teams per Pool</label>
            <input
              id="points-pool-capacity"
              type="number"
              min={2}
              max={32}
              value={poolDraft.teamsPerPool}
              onChange={event => setPoolDraft(current => ({
                ...current,
                teamsPerPool: Math.min(32, Math.max(2, Number(event.target.value) || 2)),
              }))}
              className="scoring-admin__input"
            />
          </div>
        </div>
        {teams.length === 0 ? (
          <p className="scoring-admin__hint">Add teams before configuring points table pools.</p>
        ) : (
          <div className="scoring-admin__form-grid" style={{ marginTop: '0.75rem' }}>
            {teams.map(team => {
              const assignedPool = poolPreview.assignments[team.id] || '';
              return (
                <div className="scoring-admin__field" key={team.id}>
                  <label htmlFor={`pool-team-${team.id}`}>{team.name}</label>
                  <select
                    id={`pool-team-${team.id}`}
                    className="scoring-admin__select"
                    value={assignedPool}
                    onChange={event => setPoolDraft(current => ({
                      ...current,
                      teamAssignments: { ...current.teamAssignments, [team.id]: event.target.value },
                    }))}
                  >
                    {!assignedPool && <option value="" disabled>Unassigned</option>}
                    {poolPreview.poolIds.map((poolId, index) => (
                      <option
                        key={poolId}
                        value={poolId}
                        disabled={poolLoads[poolId] >= poolDraft.teamsPerPool && assignedPool !== poolId}
                      >
                        Pool {String.fromCharCode(65 + index)}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        )}
        {poolPreview.unassignedTeamIds.length > 0 && (
          <p className="scoring-admin__hint" role="alert">
            Capacity is short by {poolPreview.unassignedTeamIds.length} team(s). Increase the pool count or teams per pool.
          </p>
        )}
      </div>

      {settingsOnly && (
        <div className="scoring-admin__form-card" style={{ marginBottom: '1rem' }}>
          <div className="scoring-admin__section-header" style={{ marginBottom: '0.75rem' }}>
            <h3>Match Schedule Defaults</h3>
          </div>

          {settingsOnly && (
            <>
              <div className="scoring-admin__form-grid">
                <div className="scoring-admin__field">
                  <label>Default Venue</label>
                  <input
                    type="text"
                    list="scoring-admin-venues"
                    value={scheduleDefaults.venue}
                    onChange={e => setScheduleDefaults(f => ({ ...f, venue: e.target.value }))}
                    placeholder="Stadium name"
                    className="scoring-admin__input"
                  />
                </div>
                <div className="scoring-admin__field">
                  <label>Default Date & Time</label>
                  <div className="scoring-admin__date-row">
                    <input
                      type="datetime-local"
                      value={scheduleDefaults.date}
                      onChange={e => setScheduleDefaults(f => ({ ...f, date: e.target.value }))}
                      className="scoring-admin__input"
                    />
                    <button
                      type="button"
                      className="scoring-admin__btn scoring-admin__btn--sm"
                      onClick={() => setScheduleDefaults(f => ({ ...f, date: localNowInputValue() }))}
                    >
                      Now
                    </button>
                  </div>
                </div>
                <div className="scoring-admin__field">
                  <label>Default Max Overs</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={scheduleDefaults.maxOvers}
                    onChange={e => {
                      const overs = Number(e.target.value) || 20;
                      const pp = overs >= 40 ? 10 : overs >= 16 ? 6 : overs >= 8 ? 3 : Math.max(2, Math.round(overs * 0.3));
                      setScheduleDefaults(f => ({ ...f, maxOvers: overs, powerplayOvers: pp }));
                    }}
                    className="scoring-admin__input"
                  />
                </div>
                <div className="scoring-admin__field">
                  <label>Default Powerplay Overs</label>
                  <input
                    type="number"
                    min={1}
                    max={scheduleDefaults.maxOvers}
                    value={scheduleDefaults.powerplayOvers}
                    onChange={e => setScheduleDefaults(f => ({ ...f, powerplayOvers: Number(e.target.value) || 1 }))}
                    className="scoring-admin__input"
                  />
                </div>
                <div className="scoring-admin__field">
                  <label>Default Match Type</label>
                  <select
                    value={scheduleDefaults.stage}
                    onChange={e => setScheduleDefaults(f => ({ ...f, stage: e.target.value as MatchStage }))}
                    className="scoring-admin__select"
                  >
                    {(Object.keys(MATCH_STAGE_LABELS) as MatchStage[]).map(stage => (
                      <option key={stage} value={stage}>{MATCH_STAGE_LABELS[stage]}</option>
                    ))}
                  </select>
                </div>
                <div className="scoring-admin__field">
                  <label>Gap Between Matches (mins)</label>
                  <input
                    type="number"
                    min={0}
                    max={180}
                    value={scheduleDefaults.gapMinutes}
                    onChange={e => setScheduleDefaults(f => ({ ...f, gapMinutes: Math.max(0, Number(e.target.value) || 0) }))}
                    className="scoring-admin__input"
                  />
                  <small className="scoring-admin__hint">Each extra 6 overs adds +50 mins between schedules automatically.</small>
                </div>
              </div>
              <div className="scoring-admin__form-actions" style={{ marginTop: '0.75rem' }}>
                <button
                  className="scoring-admin__btn scoring-admin__btn--primary"
                  onClick={() => {
                    const nextDate = getNextScheduledDate(scheduleDefaults.date, scheduleDefaults.maxOvers, scheduleDefaults.gapMinutes);
                    setScheduleDefaults(f => ({ ...f, date: nextDate }));
                  }}
                >
                  Use Next Slot
                </button>
                <button
                  className="scoring-admin__btn scoring-admin__btn--secondary"
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    try {
                      await scoringService.saveMatchScheduleDefaults(scheduleDefaults);
                      setConfig({ ...config, matchScheduleDefaults: scheduleDefaults });
                      onFeedback('Match defaults saved');
                    } catch { onFeedback('Failed to save match defaults'); }
                    finally { setSaving(false); }
                  }}
                >
                  Save Match Defaults
                </button>
              </div>
            </>
          )}
        </div>
      )}
      </>}

      {!settingsOnly && showForm && (
        <motion.div className="scoring-admin__form-card" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0 }}>
          <div className="scoring-admin__form-grid">
            <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
              <label>Team A *</label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.65rem', marginTop: '0.5rem' }}>
                {teams.filter(t => t.id !== form.teamBId).map(team => (
                  <button
                    key={team.id}
                    type="button"
                    onClick={() => setForm(f => ({ ...f, teamAId: team.id }))}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.65rem',
                      padding: '0.8rem 0.9rem',
                      borderRadius: '0.75rem',
                      border: form.teamAId === team.id ? '2px solid #2563eb' : '1px solid rgba(148, 163, 184, 0.7)',
                      background: form.teamAId === team.id ? 'rgba(37, 99, 235, 0.08)' : '#fff',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <img
                      src={team.logoUrl || 'https://placehold.co/48x48/0f172a/ffffff?text=TM'}
                      alt={team.name}
                      style={{ width: 34, height: 34, borderRadius: '50%', objectFit: 'cover', background: '#f8fafc' }}
                    />
                    <span style={{ fontWeight: 700, color: '#0f172a' }}>{team.name}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
              <label>Team B *</label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.65rem', marginTop: '0.5rem' }}>
                {teams.filter(t => t.id !== form.teamAId).map(team => (
                  <button
                    key={team.id}
                    type="button"
                    onClick={() => setForm(f => ({ ...f, teamBId: team.id }))}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.65rem',
                      padding: '0.8rem 0.9rem',
                      borderRadius: '0.75rem',
                      border: form.teamBId === team.id ? '2px solid #16a34a' : '1px solid rgba(148, 163, 184, 0.7)',
                      background: form.teamBId === team.id ? 'rgba(22, 163, 74, 0.08)' : '#fff',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <img
                      src={team.logoUrl || 'https://placehold.co/48x48/0f172a/ffffff?text=TM'}
                      alt={team.name}
                      style={{ width: 34, height: 34, borderRadius: '50%', objectFit: 'cover', background: '#f8fafc' }}
                    />
                    <span style={{ fontWeight: 700, color: '#0f172a' }}>{team.name}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="scoring-admin__field">
              <label>Venue *</label>
              <input
                type="text"
                list="scoring-admin-venues"
                value={form.venue}
                onChange={e => setForm(f => ({ ...f, venue: e.target.value }))}
                placeholder="Stadium name"
                className="scoring-admin__input"
              />
              <datalist id="scoring-admin-venues">
                {savedVenues.map(venue => <option key={venue} value={venue} />)}
              </datalist>
              <small className="scoring-admin__hint">Choose an existing location or type a new one. New venues are saved automatically.</small>
            </div>
            <div className="scoring-admin__field">
              <label>Date & Time *</label>
              <div className="scoring-admin__date-row">
                <input type="datetime-local" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} className="scoring-admin__input" />
                <button type="button" className="scoring-admin__btn scoring-admin__btn--sm" onClick={() => setForm(f => ({ ...f, date: localNowInputValue() }))}>Now</button>
              </div>
            </div>
            <div className="scoring-admin__field">
              <label>Max Overs</label>
              <input type="number" min={1} max={50} value={form.maxOvers} onChange={e => {
                const overs = Number(e.target.value);
                // Auto-calculate powerplay: T20=6, T10=3, 50-over=10, otherwise ~30% of overs (min 2)
                const pp = overs >= 40 ? 10 : overs >= 16 ? 6 : overs >= 8 ? 3 : Math.max(2, Math.round(overs * 0.3));
                setForm(f => ({ ...f, maxOvers: overs, powerplayOvers: pp, powerplayOversSelected: `1-${pp}` }));
              }} className="scoring-admin__input" />
            </div>
            <div className="scoring-admin__field">
              <label>Match Rules: Powerplay</label>
              <label className="scoring-admin__checkbox-row">
                <input type="checkbox" checked={form.powerplayEnabled} onChange={e => setForm(f => ({ ...f, powerplayEnabled: e.target.checked }))} />
                Enabled
              </label>
              <input type="text" value={form.powerplayOversSelected} disabled={!form.powerplayEnabled} onChange={e => setForm(f => ({ ...f, powerplayOversSelected: e.target.value }))} placeholder="1-6, 10-12" className="scoring-admin__input" />
              <small className="scoring-admin__hint">Overs or inclusive ranges, comma-separated (for example, 1-6, 10-12).</small>
            </div>
            <div className="scoring-admin__field">
              <label>Match Type</label>
              <select
                value={form.stage}
                onChange={e => setForm(f => ({ ...f, stage: e.target.value as MatchStage }))}
                className="scoring-admin__select"
              >
                {(Object.keys(MATCH_STAGE_LABELS) as MatchStage[]).map(stage => (
                  <option key={stage} value={stage}>{MATCH_STAGE_LABELS[stage]}</option>
                ))}
              </select>
              <small className="scoring-admin__hint">Shown on the broadcast overlay and match list.</small>
            </div>
            <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
              <small className="scoring-admin__hint">Toss is captured when scorer opens Edit Scorecard and starts the first innings.</small>
            </div>
          </div>
          <div className="scoring-admin__form-actions">
            <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave} disabled={saving}>
              <IoSave size={16} /> {editId ? 'Update' : 'Create'} Match
            </button>
            <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={resetForm}>Cancel</button>
          </div>
        </motion.div>
      )}

      {/* Match list */}
      {!settingsOnly && <>
      <div className="scoring-admin__match-list">
        {visibleMatches.length === 0 && (
          <div className="scoring-admin__empty">
            {matchListMode === 'time-default'
              ? 'No live or near-time matches right now. Switch to Upcoming, Live, or Completed from the dropdown.'
              : 'No matches found in this category.'}
          </div>
        )}
        {visibleMatches.map(match => (
          <Fragment key={match.id}>
          <div className="scoring-admin__match-card">
            <div className="scoring-admin__match-teams">
              <span className="scoring-admin__team-name">{match.teamA.name}</span>
              <span className="scoring-admin__vs">vs</span>
              <span className="scoring-admin__team-name">{match.teamB.name}</span>
            </div>
            <div className="scoring-admin__match-meta">
              <strong>Match {matchNumbers.get(match.id)}</strong>
              <span>{match.venue}</span>
              <span>{formatMatchDateTime(match.date)}</span>
              <span>{match.maxOvers} overs</span>
              <span className={`scoring-admin__stage scoring-admin__stage--${match.stage || 'league'}`}>
                {MATCH_STAGE_LABELS[match.stage || 'league']}
              </span>
              <span className={`scoring-admin__status scoring-admin__status--${match.status}`}>{match.status}</span>
              {match.interruption && <span role="status">{match.interruption.kind}: {match.interruption.reason}</span>}
              {singleOverlayMode && match.id === activeMatchId && (
                <span className="scoring-admin__status scoring-admin__status--live">🔗 ACTIVE OVERLAY</span>
              )}
            </div>
            {/* Match ID & Quick Links */}
            {!mobile && <div className="scoring-admin__match-id-row">
              <span className="scoring-admin__match-id" title="Click to copy" onClick={() => { navigator.clipboard.writeText(match.id); onFeedback('Match ID copied'); }}>
                ID: {match.id}
              </span>
            </div>}
            {(!mobile || mobileOptions.broadcast) && (singleOverlayMode ? (
              <div className="scoring-admin__match-links">
                <span className="scoring-admin__hint">🔗 Overlay / Dock / Scorer use the universal quick actions above — no per-match link needed</span>
                <button className="scoring-admin__link-btn" onClick={() => window.open(`${baseUrl}/cricket/scorer/camera?matchId=${match.id}`, '_blank')} title="Mobile Camera Recorder">
                  <IoVideocam size={13} /> Camera
                </button>
              </div>
            ) : (
              <div className="scoring-admin__match-links">
                <button className="scoring-admin__link-btn" onClick={() => navigate(`/cricket/scorer/update?matchId=${match.id}`)} title="Update Scorecard">
                  <IoPencil size={13} /> Edit Scorecard
                </button>
                <button className="scoring-admin__link-btn" onClick={() => window.open(`${baseUrl}/cricket/scorer/obs-overlay?matchId=${match.id}`, '_blank')} title="Open OBS Overlay">
                  <IoDesktop size={13} /> OBS Overlay
                </button>
                <button className="scoring-admin__link-btn" onClick={() => window.open(`${baseUrl}/cricket/scorer/camera?matchId=${match.id}`, '_blank')} title="Mobile Camera Recorder">
                  <IoVideocam size={13} /> Camera
                </button>
                <button className="scoring-admin__link-btn" onClick={() => { navigator.clipboard.writeText(`${baseUrl}/cricket/scorer/obs-overlay?matchId=${match.id}`); onFeedback('OBS URL copied'); }} title="Copy OBS Overlay URL">
                  <IoLink size={13} /> Copy URL
                </button>
                <button
                  className="scoring-admin__link-btn"
                  onClick={() => window.open(`${baseUrl}/cricket/scorer/obs-dock?matchId=${match.id}`, '_blank')}
                  title="Open OBS Control Dock (locked to this match)"
                >
                  <IoGameController size={13} /> Control Dock
                </button>
                <button
                  className="scoring-admin__link-btn scoring-admin__link-btn--copy"
                  onClick={() => { navigator.clipboard.writeText(`${baseUrl}/cricket/scorer/obs-dock?matchId=${match.id}`); onFeedback('Dock URL copied — paste in OBS Custom Browser Docks'); }}
                  title="Copy dock URL to add to OBS"
                >
                  <IoLink size={13} /> Copy Dock URL
                </button>
              </div>
            ))}
            <div className="scoring-admin__match-actions">
              {mobile && match.status === 'live' && <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--primary" onClick={() => navigate(`/cricket/scorer/update?matchId=${match.id}&pin=1`)}><IoPencil size={14} /> Resume scoring</button>}
              <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--primary" onClick={() => setSquadMatchId(match.id)}>
                <IoPeople size={14} /> Squad
              </button>
              {match.status === 'scheduled' && !match.interruption && (
                <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--success" onClick={() => handleStart(match.id)}>
                  <IoPlay size={14} /> Start
                </button>
              )}
              {match.status === 'live' && (
                <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--warning" onClick={() => handleStatusChange(match.id, 'completed')}>
                  <IoStop size={14} /> End
                </button>
              )}
              {match.status !== 'completed' && match.status !== 'abandoned' && <button
                className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--warning"
                onClick={() => { setInterruptionMatch(match); setInterruptionKind('delayed'); setInterruptionReason('Rain'); }}
              >Delay / Postpone / Abandon</button>}
              {match.interruption && match.status !== 'abandoned' && <button
                className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--success"
                onClick={async () => {
                  try { await scoringService.updateMatch(match.id, { interruption: null }); onFeedback('Match interruption cleared'); }
                  catch { onFeedback('Failed to resume match'); }
                }}
              >Resume</button>}
              {singleOverlayMode && match.status === 'completed' && match.id === activeMatchId && (
                <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--success" onClick={handleStartNext}>
                  <IoPlay size={14} /> Start Next Match
                </button>
              )}
              <button className="scoring-admin__btn scoring-admin__btn--sm" onClick={() => handleEdit(match)}>Edit</button>
              <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" onClick={() => handleDelete(match.id)}>
                <IoTrash size={14} />
              </button>
            </div>
          </div>
          {syncMatchId === match.id && syncProvider === 'cricheroes' && (
            <CricHeroesSyncPanel match={match} teams={teams} soldPlayers={soldPlayers} sync={sync} nameMappings={nameMappings} setNameMappings={setNameMappings} />
          )}
          </Fragment>
        ))}
      </div>
      {syncMatch && syncProvider === 'cricheroes' && !visibleMatches.some(match => match.id === syncMatch.id) && (
        <CricHeroesSyncPanel match={syncMatch} teams={teams} soldPlayers={soldPlayers} sync={sync} nameMappings={nameMappings} setNameMappings={setNameMappings} />
      )}

      {/* Squad Selection Modal */}
      <AnimatePresence>
        {squadMatchId && (() => {
          const sqMatch = matches.find(m => m.id === squadMatchId);
          if (!sqMatch) return null;
          return (
            <SquadSelectionModal
              match={sqMatch}
              soldPlayers={soldPlayers}
              onSave={async (matchId, lineupA, lineupB, impactA, impactB) => {
                try {
                  await scoringService.saveLineup(matchId, lineupA);
                  await scoringService.saveLineup(matchId, lineupB);

                  const existingState = await scoringService.getPreMatchState(matchId);
                  const mergedState: PreMatchState = {
                    matchId,
                    phase: existingState?.phase || 'idle',
                    tossResult: existingState?.tossResult,
                    squadRevealConfig: existingState?.squadRevealConfig || {
                      autoReveal: true,
                      delayAfterTossSeconds: 10,
                      playerRevealIntervalMs: 2000,
                    },
                    impactPlayers: {
                      teamA: impactA,
                      teamB: impactB,
                    },
                    revealedPlayersTeamA: existingState?.revealedPlayersTeamA || [],
                    revealedPlayersTeamB: existingState?.revealedPlayersTeamB || [],
                    lastUpdated: Date.now(),
                  };

                  await scoringService.savePreMatchState(matchId, mergedState);
                  onFeedback('Squad + impact subs saved successfully');
                  setSquadMatchId(null);
                } catch (err) {
                  onFeedback(`Failed to save squad: ${err}`);
                }
              }}
              onClose={() => setSquadMatchId(null)}
            />
          );
        })()}
      </AnimatePresence>
      {interruptionMatch && <div className="score-update__modal-overlay">
        <div className="score-update__modal" role="dialog" aria-modal="true" aria-label="Match interruption">
          <h3>Match {matchNumbers.get(interruptionMatch.id)} interruption</h3>
          <label>Match status<select className="scoring-admin__select" value={interruptionKind} onChange={event => setInterruptionKind(event.target.value as typeof interruptionKind)}>
            <option value="delayed">Delayed</option><option value="postponed">Postponed</option><option value="abandoned">Abandoned</option>
          </select></label>
          <label>Reason<input className="scoring-admin__input" value={interruptionReason} maxLength={180} onChange={event => setInterruptionReason(event.target.value)} /></label>
          <div className="score-update__modal-actions">
            <button className="scoring-admin__btn" onClick={() => setInterruptionMatch(null)} disabled={saving}>Cancel</button>
            <button className="scoring-admin__btn scoring-admin__btn--warning" disabled={saving || !interruptionReason.trim()} onClick={async () => {
              if (interruptionKind === 'abandoned' && !confirm('Abandon this match? This marks it as no longer playable.')) return;
              setSaving(true);
              try {
                cancelPreMatchSequence(interruptionMatch.id);
                await scoringService.updateMatch(interruptionMatch.id, {
                  ...(interruptionKind === 'abandoned' ? { status: 'abandoned' as const } : {}),
                  interruption: { kind: interruptionKind, reason: interruptionReason.trim(), updatedAt: Date.now() },
                });
                onFeedback(`Match ${interruptionKind}`);
                setInterruptionMatch(null);
              } catch { onFeedback('Failed to update match interruption'); }
              finally { setSaving(false); }
            }}>Confirm</button>
          </div>
        </div>
      </div>}
      </>}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// PROVIDER TAB
// ═══════════════════════════════════════════════════════════════════════════════

function ProviderTab({ matches, teams, soldPlayers, onFeedback, sync, nameMappings, setNameMappings }: {
  matches: MatchSetup[];
  teams: { id: string; name: string; logoUrl?: string; primaryColor?: string }[];
  soldPlayers: SoldPlayer[];
  onFeedback: (msg: string) => void;
  sync: CricHeroesSyncState;
  nameMappings: CricHeroesNameMappings;
  setNameMappings: React.Dispatch<React.SetStateAction<CricHeroesNameMappings>>;
}) {
  const [configs, setConfigs] = useState<Record<string, MatchScoringConfig>>({});
  const autoMatchOption = '__auto__';
  const [selectedSyncMatchId, setSelectedSyncMatchId] = useState(() => matches.find(match => match.status === 'live')?.id || autoMatchOption);
  const lastContextLog = useRef('');
  const source = sync.latest;
  const selectedMatch = matches.find(match => match.id === selectedSyncMatchId);
  const matchByNames = source && matches.find(match => {
    const teamA = normalizeCricHeroesName(match.teamA.name);
    const teamB = normalizeCricHeroesName(match.teamB.name);
    const battingTeam = normalizeCricHeroesName(source.battingTeam);
    const bowlingTeam = normalizeCricHeroesName(source.bowlingTeam);
    return (teamA === battingTeam && teamB === bowlingTeam) || (teamA === bowlingTeam && teamB === battingTeam);
  });
  const sourceTeamIds = source
    ? [nameMappings.teamAliases[normalizeCricHeroesName(source.battingTeam)], nameMappings.teamAliases[normalizeCricHeroesName(source.bowlingTeam)]].filter(Boolean)
    : [];
  const matchByAliases = sourceTeamIds.length === 2 && matches.find(match =>
    [match.teamA.id, match.teamB.id].every(teamId => sourceTeamIds.includes(teamId)));
  const onlyLiveMatch = matches.filter(match => match.status === 'live').length === 1
    ? matches.find(match => match.status === 'live')
    : undefined;
  const resolvedMatch = selectedMatch || matchByNames || matchByAliases || onlyLiveMatch || null;

  useEffect(() => {
    if (!source) return;
    const scoreSummary = `${source.battingTeam}|${source.bowlingTeam}|${source.runs}/${source.wickets}|${source.overs}|${source.latestTextEvent}`;
    const contextKey = `${selectedSyncMatchId}|${resolvedMatch?.id || 'unresolved'}|${scoreSummary}`;
    if (contextKey === lastContextLog.current) return;
    lastContextLog.current = contextKey;
    const matchLabel = resolvedMatch
      ? `${resolvedMatch.teamA.name} vs ${resolvedMatch.teamB.name}${selectedMatch ? ' (selected)' : ' (auto-detected)'}`
      : 'Match unresolved; select the current match';
    sync.appendLog(`Match context: ${matchLabel}. Live feed: ${source.battingTeam} ${source.runs}/${source.wickets} vs ${source.bowlingTeam}, ${source.overs} overs${source.latestTextEvent ? `, ${source.latestTextEvent}` : ''}.`);
  }, [source, selectedSyncMatchId, resolvedMatch, selectedMatch, sync.appendLog]);

  useEffect(() => {
    // Load config for each match
    const loadConfigs = async () => {
      const result: Record<string, MatchScoringConfig> = {};
      for (const match of matches) {
        const cfg = await scoringService.getMatchConfig(match.id);
        if (cfg) result[match.id] = cfg;
      }
      setConfigs(result);
    };
    if (matches.length > 0) loadConfigs();
  }, [matches]);

  const handleSaveConfig = async (matchId: string, provider: string) => {
    try {
      const config: MatchScoringConfig = {
        ...(configs[matchId] || {}),
        provider: provider as MatchScoringConfig['provider'],
      };
      await scoringService.configureMatchScoring(matchId, config);
      setConfigs(prev => ({ ...prev, [matchId]: config }));
      onFeedback(`Provider set to ${provider}`);
    } catch {
      onFeedback('Failed to save config');
    }
  };

  const providers = scoringService.getAvailableProviders();

  return (
    <div className="scoring-admin__section">
      <div className="scoring-admin__section-header">
        <h2>Scoring Providers</h2>
      </div>

      <div className="scoring-admin__sync-download-row">
        <a className="scoring-admin__btn scoring-admin__btn--primary" href={CRICHEROES_EXTENSION.url} download="cricheroes-live-sync.zip">Download Chrome extension</a>
        <span>Chrome extension settings: enter <code>chrome://extensions/</code> in Chrome’s address bar.</span>
      </div>
      <section className="scoring-admin__sync-guide" aria-labelledby="cricheroes-sync-guide-title">
        <div className="scoring-admin__sync-guide-heading">
          <div>
            <h3 id="cricheroes-sync-guide-title">Connect CricHeroes</h3>
            <p>One-time browser setup. The Providers page receives sync data; you do not need to open the feed console.</p>
          </div>
          <span>Same Chrome profile</span>
        </div>
        <ol>
          <li><strong>Install:</strong> download and extract the ZIP. Open <code>chrome://extensions/</code>, turn on <strong>Developer mode</strong>, choose <strong>Load unpacked</strong>, then select the extracted <code>cricheroes-live-sync</code> folder.</li>
          <li><strong>Configure:</strong> open the extension from Chrome’s Extensions menu. Paste the CricHeroes match scorecard URL, enable <strong>Scorecard</strong>, <strong>Commentary</strong>, and <strong>Teams</strong>, then save.</li>
          <li><strong>Receive live scores:</strong> keep this Providers page open, select the app match below, and open the configured CricHeroes scorecard in another tab. Keep both tabs in the same Chrome profile.</li>
          <li><strong>Capture squads:</strong> with Teams enabled, open each CricHeroes team profile’s <strong>Members</strong> tab once. Wait for its player cards to load, then map the captured team and players below.</li>
        </ol>
        <p className="scoring-admin__sync-guide-note"><strong>Nothing showing?</strong> Reload both tabs, confirm the extension is enabled and the match URL matches the scorecard, then revisit the Members tab. The console is optional and only provides diagnostic logs.</p>
      </section>
      <CricHeroesSelectorSettings />

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">Provider Availability</h3>
        <p className="scoring-admin__hint">Review the extension feed, choose the receiving match, and maintain reusable CricHeroes team/player name mappings here.</p>
        <div className="scoring-admin__provider-badges">
          {providers.map(provider => {
            const isCricHeroes = provider.provider === 'cricheroes';
            const isReady = isCricHeroes ? sync.bridgeReady : provider.configured;
            const status = isCricHeroes
              ? sync.bridgeReady ? 'In Sync With Extension' : 'Not Configured'
              : provider.configured ? 'Ready' : 'Not Configured';
            return (
              <span key={provider.provider} className={`scoring-admin__badge ${isReady ? 'scoring-admin__badge--active' : ''}`}>
                {provider.name} — {status}
              </span>
            );
          })}
        </div>
      </div>

      <label className="scoring-admin__field" style={{ maxWidth: 440, margin: '1rem 0' }}>
        <span className="scoring-admin__field-label">Current match for CricHeroes feed</span>
        <select className="scoring-admin__select" value={selectedSyncMatchId} onChange={event => setSelectedSyncMatchId(event.target.value)}>
          <option value={autoMatchOption}>Auto-detect current live match</option>
          {matches.map(match => <option key={match.id} value={match.id}>{match.teamA.name} vs {match.teamB.name} ({match.status})</option>)}
        </select>
      </label>
      {resolvedMatch && configs[resolvedMatch.id]?.provider === 'cricheroes' ? (
        <CricHeroesSyncPanel match={resolvedMatch} teams={teams} soldPlayers={soldPlayers} sync={sync} nameMappings={nameMappings} setNameMappings={setNameMappings} />
      ) : (
        <div className="scoring-admin__empty">
          {resolvedMatch
            ? `CricHeroes sync is hidden because ${resolvedMatch.teamA.name} vs ${resolvedMatch.teamB.name} uses ${configs[resolvedMatch.id]?.provider || 'manual'} scoring. Select CricHeroes in Per-Match Provider to configure team/player mapping and imports.`
            : 'Choose a match and set its provider to CricHeroes to configure sync and player mappings.'}
        </div>
      )}

      <h3 className="scoring-admin__subsection-title" style={{ marginTop: '1.5rem' }}>Per-Match Provider</h3>
      {matches.length === 0 && (
        <div className="scoring-admin__empty">Create matches first to configure providers.</div>
      )}
      {matches.map(match => (
        <div key={match.id} className="scoring-admin__form-card" style={{ marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span className="scoring-admin__team-name" style={{ fontSize: '0.85rem' }}>
              {match.teamA.name} vs {match.teamB.name}
            </span>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              {providers.map(p => (
                <button
                  key={p.provider}
                  className={`scoring-admin__btn scoring-admin__btn--sm ${configs[match.id]?.provider === p.provider ? 'scoring-admin__btn--primary' : ''}`}
                  onClick={() => handleSaveConfig(match.id, p.provider)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      ))}

      <CricHeroesReaderPanel matches={matches} configs={configs} setConfigs={setConfigs} onFeedback={onFeedback} />

      <div className="scoring-admin__form-card" style={{ marginTop: '1.5rem' }}>
        <h3 className="scoring-admin__subsection-title">🔌 Future Adapters</h3>
        <p className="scoring-admin__hint">
          The scoring system uses an adapter pattern. Future providers (CricBuzz, custom webhooks, third-party APIs) can be plugged in without changing existing code.
          Contact the development team to add a new adapter.
        </p>
      </div>
    </div>
  );
}

function CricHeroesSelectorSettings() {
  const selectorStorageKey = `cricheroes-selectors:${getActiveTenant()}`;
  const [selectors, setSelectors] = useState<CricHeroesSelectorConfig>(() => {
    try {
      return { ...DEFAULT_CRICHEROES_SELECTORS, ...JSON.parse(localStorage.getItem(selectorStorageKey) || '{}') as Partial<CricHeroesSelectorConfig> };
    } catch {
      return DEFAULT_CRICHEROES_SELECTORS;
    }
  });
  const [status, setStatus] = useState('');

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.source !== 'CRICHEROES_SYNC_CONFIG_RESULT') return;
      const result = event.data.data as { saved?: unknown; error?: unknown } | undefined;
      setStatus(result?.saved === true
        ? 'Custom selectors saved to the extension.'
        : `Could not save selectors: ${typeof result?.error === 'string' ? result.error : 'extension not responding'}`);
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const selectorFields: Array<{ key: keyof CricHeroesSelectorConfig; label: string }> = [
    { key: 'teamContainers', label: 'Team score containers' },
    { key: 'teamName', label: 'Team name' },
    { key: 'teamActive', label: 'Active batting team marker' },
    { key: 'teamOvers', label: 'Team overs' },
    { key: 'batterTable', label: 'Batting scorecard table' },
    { key: 'bowlerTable', label: 'Bowling scorecard table' },
    { key: 'latestCommentary', label: 'Latest commentary' },
    { key: 'fullCommentaryTab', label: 'Full commentary section' },
    { key: 'scorecardHead', label: 'Innings scorecard header' },
    { key: 'scorecardWrapper', label: 'Innings scorecard details' },
    { key: 'teamNameAndScore', label: 'Scorecard team and total' },
    { key: 'scorecardOvers', label: 'Scorecard overs' },
    { key: 'scorecardSelectedTeam', label: 'Selected commentary team' },
    { key: 'teamRosterRoot', label: 'Team Members content' },
    { key: 'teamRosterHeader', label: 'Team Members profile link' },
  ];

  const saveSelectors = () => {
    localStorage.setItem(selectorStorageKey, JSON.stringify(selectors));
    window.postMessage({ source: 'CRICHEROES_SYNC_CONFIG', data: { selectors } }, window.location.origin);
    setStatus('Sending custom selectors to the extension…');
  };

  return (
    <details className="scoring-admin__sync-config">
      <summary>Advanced CricHeroes selectors <span>CSS classes and elements</span></summary>
      <p className="scoring-admin__hint">Customize the CSS selectors used to find CricHeroes page elements. Enter a class such as .scoreWrapper, an ID such as #scorecard, or any CSS selector. Changes apply on the next extension poll.</p>
      <div className="scoring-admin__selector-grid">
        {selectorFields.map(field => (
          <label className="scoring-admin__field" key={field.key}>
            <span className="scoring-admin__field-label">{field.label} CSS selector</span>
            <input
              className="scoring-admin__input"
              value={selectors[field.key]}
              onChange={event => setSelectors(current => ({ ...current, [field.key]: event.target.value }))}
              placeholder=".className, #elementId, or [attribute]"
            />
          </label>
        ))}
      </div>
      <div className="scoring-admin__form-actions">
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={saveSelectors}>Save custom selectors</button>
        {status && <span className="scoring-admin__hint" role="status">{status}</span>}
      </div>
    </details>
  );
}

function CricHeroesSyncPanel({ match, teams, soldPlayers, sync, nameMappings, setNameMappings }: Readonly<{
  match: MatchSetup | null;
  teams: { id: string; name: string; logoUrl?: string; primaryColor?: string }[];
  soldPlayers: SoldPlayer[];
  sync: CricHeroesSyncState;
  nameMappings: CricHeroesNameMappings;
  setNameMappings: React.Dispatch<React.SetStateAction<CricHeroesNameMappings>>;
}>) {
  const { latest: source, scorecards, teamRosters, logs, bridgeReady, clearLogs, commentaryHistory } = sync;
  const mappingStorageKey = `cricheroes-player-maps:${getActiveTenant()}:${match?.id || 'auto'}`;
  const fullSquadPreferenceKey = `cricheroes-full-squad-mapping:${getActiveTenant()}`;
  const [lineups, setLineups] = useState<{ teamA: MatchSquadPlayer[]; teamB: MatchSquadPlayer[] }>({ teamA: [], teamB: [] });
  const [legacyMappings, setLegacyMappings] = useState<Record<string, string>>({});
  const [mapFullSquad, setMapFullSquad] = useState(() => localStorage.getItem(fullSquadPreferenceKey) === 'true');

  useEffect(() => {
    if (!match) {
      setLineups({ teamA: [], teamB: [] });
      return;
    }
    let cancelled = false;
    const loadLineups = async () => {
      let teamA: MatchLineup | null = null;
      let teamB: MatchLineup | null = null;
      try {
        [teamA, teamB] = await Promise.all([
          scoringService.getLineup(match.id, match.teamA.id),
          scoringService.getLineup(match.id, match.teamB.id),
        ]);
      } catch { /* use auction rosters when saved match lineups are unavailable */ }
      const fromAuction = (teamId: string, teamName: string): MatchSquadPlayer[] => soldPlayers
        .filter(player => player.teamId === teamId || (!player.teamId && player.teamName === teamName))
        .map((player, index) => ({
          playerId: player.id,
          playerName: player.name,
          role: player.role || 'Player',
          battingOrder: index + 1,
          imageUrl: player.imageUrl,
          auctionPrice: player.soldAmount,
        }));
      if (!cancelled) {
        setLineups({
          teamA: teamA?.players.length ? teamA.players : fromAuction(match.teamA.id, match.teamA.name),
          teamB: teamB?.players.length ? teamB.players : fromAuction(match.teamB.id, match.teamB.name),
        });
      }
    };
    void loadLineups();
    return () => { cancelled = true; };
  }, [match?.id, match?.teamA.id, match?.teamB.id, match?.teamA.name, match?.teamB.name, soldPlayers]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(mappingStorageKey);
      setLegacyMappings(saved ? JSON.parse(saved) as Record<string, string> : {});
    } catch {
      setLegacyMappings({});
    }
  }, [mappingStorageKey]);

  const saveAlias = (kind: 'teamAliases' | 'playerAliases', sourceName: string, targetId: string, legacyKey?: string, scopeTeamId?: string) => {
    const normalizedName = normalizeCricHeroesName(sourceName);
    const aliasKey = kind === 'playerAliases' && scopeTeamId ? `${scopeTeamId}::${normalizedName}` : normalizedName;
    if (!aliasKey) return;
    const nextAliases = { ...nameMappings[kind] };
    if (targetId) nextAliases[aliasKey] = targetId;
    else delete nextAliases[aliasKey];
    const nextMappings = { ...nameMappings, [kind]: nextAliases };
    setNameMappings(nextMappings);
    localStorage.setItem(getCricHeroesNameMappingsKey(), JSON.stringify(nextMappings));
    void cricHeroesMappingService.save(nextMappings).catch(() => {});
    if (legacyKey && match) {
      const nextLegacyMappings = { ...legacyMappings, [legacyKey]: targetId };
      setLegacyMappings(nextLegacyMappings);
      localStorage.setItem(mappingStorageKey, JSON.stringify(nextLegacyMappings));
    }
  };

  const teamSide = (teamName: string): 'teamA' | 'teamB' | null => {
    if (!match || !teamName) return null;
    const aliasId = nameMappings.teamAliases[normalizeCricHeroesName(teamName)];
    if (aliasId === match.teamA.id || normalizeCricHeroesName(match.teamA.name) === normalizeCricHeroesName(teamName)) return 'teamA';
    if (aliasId === match.teamB.id || normalizeCricHeroesName(match.teamB.name) === normalizeCricHeroesName(teamName)) return 'teamB';
    return null;
  };

  const battingSide: 'teamA' | 'teamB' | null = teamSide(source?.battingTeam || '')
    || (teamSide(source?.bowlingTeam || '') === 'teamA' ? 'teamB' : teamSide(source?.bowlingTeam || '') === 'teamB' ? 'teamA' : null);
  const bowlingSide: 'teamA' | 'teamB' | null = battingSide ? (battingSide === 'teamA' ? 'teamB' : 'teamA') : null;
  const allRosterPlayers = [...lineups.teamA, ...lineups.teamB];
  const playersForSide = (side: 'teamA' | 'teamB' | null) => side ? lineups[side] : [];
  const currentPlayerRows = [
    { key: 'striker', label: 'Striker', sourceName: source?.striker || '', side: battingSide },
    { key: 'nonStriker', label: 'Non-striker', sourceName: source?.nonStriker || '', side: battingSide },
    { key: 'bowler', label: 'Bowler', sourceName: source?.bowler || '', side: bowlingSide },
  ];
  const playerRows = new Map<string, { key: string; label: string; sourceName: string; side: 'teamA' | 'teamB' | null; legacyKey?: string }>();
  for (const row of currentPlayerRows) {
    const key = normalizeCricHeroesName(row.sourceName);
    if (key) playerRows.set(key, { ...row, legacyKey: row.key });
  }
  if (mapFullSquad && source) {
    const selectedScorecard = source.scorecards?.find(innings => innings.inningsNumber === source.inningsNumber);
    const scorecardBatsmen = selectedScorecard?.batsmen || source.batsmen;
    const scorecardBowlers = selectedScorecard?.bowlers || source.bowlers;
    for (const batter of scorecardBatsmen) {
      const key = normalizeCricHeroesName(batter.name);
      if (key && !playerRows.has(key)) playerRows.set(key, { key: `squad-${key}`, label: 'Squad batter', sourceName: batter.name, side: battingSide });
    }
    for (const bowler of scorecardBowlers) {
      const key = normalizeCricHeroesName(bowler.name);
      if (key && !playerRows.has(key)) playerRows.set(key, { key: `squad-${key}`, label: 'Squad bowler', sourceName: bowler.name, side: bowlingSide });
    }
  }

  const findExactPlayer = (name: string, players: MatchSquadPlayer[]) =>
    players.find(player => normalizeCricHeroesName(player.playerName) === normalizeCricHeroesName(name))?.playerId || '';
  const rosterTeamOptions = match ? [match.teamA, match.teamB] : teams;
  const resolveRosterTeamId = (teamName: string) => {
    const aliasId = nameMappings.teamAliases[normalizeCricHeroesName(teamName)];
    if (aliasId && rosterTeamOptions.some(team => team.id === aliasId)) return aliasId;
    return rosterTeamOptions.find(team => normalizeCricHeroesName(team.name) === normalizeCricHeroesName(teamName))?.id || '';
  };
  const playersForRosterTeam = (teamId: string) => {
    const lineup = match?.teamA.id === teamId ? lineups.teamA : match?.teamB.id === teamId ? lineups.teamB : null;
    if (lineup?.length) return lineup;
    return soldPlayers.filter(player => player.teamId === teamId).map((player, index) => ({
      playerId: player.id,
      playerName: player.name,
      role: player.role || 'Player',
      battingOrder: index + 1,
    }));
  };
  return (
    <div className="scoring-admin__form-card scoring-admin__sync-card">
      <h3 className="scoring-admin__subsection-title">CricHeroes Browser Sync{match ? ` - ${match.teamA.name} vs ${match.teamB.name}` : ''}</h3>
      <p className="scoring-admin__hint">Live feed details are logged below. Map CricHeroes team/player names to app names once; tenant-level aliases are reused across matches.</p>
      <details className="scoring-admin__sync-console" open>
        <summary>Pre-match name mappings <span>Configure both teams before match day</span></summary>
        <p>Enter CricHeroes team and player names before the live scorecard opens. These tenant mappings are reused automatically for each matching team.</p>
        {rosterTeamOptions.length > 0 ? (
          <div className="scoring-admin__prematch-team-grid">
            {rosterTeamOptions.map((team, teamIndex) => {
              const players = playersForRosterTeam(team.id);
              const playerAliasPrefix = `${team.id}::`;
              const playerAliases = Object.entries(nameMappings.playerAliases)
                .filter(([key]) => key.startsWith(playerAliasPrefix))
                .map(([key, playerId]) => ({ sourceName: key.slice(playerAliasPrefix.length), playerId }));
              const teamAliases = Object.entries(nameMappings.teamAliases)
                .filter(([, teamId]) => teamId === team.id)
                .map(([sourceName]) => sourceName);
              return (
                <PreMatchCricHeroesTeamMappingCard
                  key={team.id}
                  team={team}
                  sideLabel={match ? (teamIndex === 0 ? 'TEAM A' : 'TEAM B') : `TEAM ${teamIndex + 1}`}
                  players={players}
                  teamAliases={teamAliases}
                  playerAliases={playerAliases}
                  onSaveTeamAlias={sourceName => saveAlias('teamAliases', sourceName, team.id)}
                  onRemoveTeamAlias={sourceName => saveAlias('teamAliases', sourceName, '')}
                  onSavePlayerAlias={(sourceName, playerId) => saveAlias('playerAliases', sourceName, playerId, undefined, team.id)}
                  onRemovePlayerAlias={sourceName => saveAlias('playerAliases', sourceName, '', undefined, team.id)}
                />
              );
            })}
          </div>
        ) : <p className="scoring-admin__sync-empty">Add app teams before configuring CricHeroes mappings.</p>}
      </details>
      <div className="scoring-admin__sync-toolbar">
        <span className={`scoring-admin__sync-status ${bridgeReady ? 'is-live' : ''}`}>
          <span />{source && bridgeReady
            ? 'Receiving CricHeroes data'
            : bridgeReady
              ? 'Extension connected - waiting for score'
              : source
                ? 'Extension disconnected - last score received'
                : 'Waiting for extension connection'}
        </span>
      </div>

      {source && (
        <div className="scoring-admin__sync-scoreline">
          <span>{source.battingTeam || 'Batting team'} {source.runs}/{source.wickets} vs {source.bowlingTeam || 'Bowling team'}</span>
          <span>{source.overs} overs</span>
          <span>{source.striker || 'Striker'}: {source.ballsFaced} balls, {source.sixes} sixes</span>
          {source.latestTextEvent && <span className="scoring-admin__sync-event">{source.latestTextEvent}</span>}
        </div>
      )}

      {scorecards.length > 0 && (
        <details className="scoring-admin__sync-console">
          <summary>Captured innings scorecards <span>{scorecards.length} innings · selected {source?.inningsNumber || 'not identified'}</span></summary>
          <div className="scoring-admin__sync-console-output">
            {scorecards.map(innings => (
              <section key={`${innings.inningsNumber}-${innings.battingTeam}`}>
                <strong>{innings.inningsNumber}. {innings.battingTeam} {innings.runs ?? '—'}/{innings.wickets ?? '—'} ({innings.overs ?? '—'} ov)</strong>
                <span>{innings.statsComplete ? 'Player figures complete' : 'Some canvas-rendered figures are unavailable to the extension; those values are not imported as zero.'}</span>
                {innings.extras !== null && <span>Extras {innings.extras} (WD {innings.extrasBreakdown.wides ?? '—'}, NB {innings.extrasBreakdown.noBalls ?? '—'}, B {innings.extrasBreakdown.byes ?? '—'}, LB {innings.extrasBreakdown.legByes ?? '—'})</span>}
                {innings.batsmen.map(player => (
                  <span key={`bat-${player.name}`}>Bat: {player.name} {player.runs ?? '—'} ({player.balls ?? '—'}) · {player.dismissal || (player.isOut ? 'out' : 'not out')}</span>
                ))}
                {innings.bowlers.map(player => (
                  <span key={`bowl-${player.name}`}>Bowl: {player.name} {player.overs ?? '—'}-{player.maidens ?? '—'}-{player.runs ?? '—'}-{player.wickets ?? '—'} · Eco {player.economy ?? '—'}</span>
                ))}
                {innings.fallOfWickets && <span>{innings.fallOfWickets}</span>}
                {innings.yetToBat && <span>{innings.yetToBat}</span>}
              </section>
            ))}
          </div>
        </details>
      )}

      <details className="scoring-admin__sync-console" open={teamRosters.length === 0}>
        <summary>Team roster capture and mapping <span>{teamRosters.length} saved CricHeroes teams</span></summary>
        <p>One-time roster setup:</p>
        <ol className="scoring-admin__roster-steps">
          <li>In the extension popup, enable Teams and save the setting.</li>
          <li>Open each CricHeroes team profile’s Members tab once while this Providers page is open.</li>
          <li>Map each captured team, then map its players. Name aliases are saved for this tenant and reused later.</li>
        </ol>
        {teamRosters.length === 0 ? (
          <p className="scoring-admin__sync-empty">No roster received yet. Open a CricHeroes URL ending in /team-profile/.../members and wait for its player cards to load.</p>
        ) : (
          <div className="scoring-admin__sync-console-output">
            {teamRosters.map(roster => {
              const appTeamId = resolveRosterTeamId(roster.teamName);
              const appPlayers = playersForRosterTeam(appTeamId);
              return (
                <section key={roster.sourceTeamId}>
                  <strong>{roster.teamName} <span>· {roster.players.length} players · ID {roster.sourceTeamId}</span></strong>
                  <span>Captured {roster.capturedAt ? new Date(roster.capturedAt).toLocaleString() : 'time unavailable'}</span>
                  <div className="scoring-admin__mapping-row">
                    <div className="scoring-admin__mapping-source"><span>App team</span><strong>Link this CricHeroes squad</strong></div>
                    <select
                      className="scoring-admin__select"
                      value={appTeamId}
                      onChange={event => saveAlias('teamAliases', roster.teamName, event.target.value)}
                      aria-label={`Map CricHeroes team ${roster.teamName} to an app team`}
                      disabled={rosterTeamOptions.length === 0}
                    >
                      <option value="">Select app team</option>
                      {rosterTeamOptions.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                    </select>
                  </div>
                  {roster.players.map(player => {
                    const aliasId = resolveCricHeroesPlayerAlias(nameMappings, player.name, appTeamId);
                    const exactId = findExactPlayer(player.name, appPlayers);
                    const playerId = [aliasId, exactId].find(id => id && appPlayers.some(appPlayer => appPlayer.playerId === id)) || '';
                    return (
                      <div className="scoring-admin__mapping-row" key={`${roster.sourceTeamId}-${player.sourcePlayerId}`}>
                        <div className="scoring-admin__mapping-source">
                          <span>{player.badges.length ? player.badges.join(' · ') : `CricHeroes ID ${player.sourcePlayerId}`}</span>
                          <strong>{player.name}</strong>
                        </div>
                        <select
                          className="scoring-admin__select"
                          value={playerId}
                          onChange={event => saveAlias('playerAliases', player.name, event.target.value, undefined, appTeamId)}
                          aria-label={`Map CricHeroes player ${player.name} to an app player`}
                          disabled={!appPlayers.length}
                        >
                          <option value="">Select app player</option>
                          {appPlayers.map(appPlayer => <option key={appPlayer.playerId} value={appPlayer.playerId}>{appPlayer.playerName}</option>)}
                        </select>
                      </div>
                    );
                  })}
                  {!appTeamId && <span>Choose an app team to load its players for mapping.</span>}
                  {appTeamId && !appPlayers.length && <span>No app squad players found for this team; add its lineup or auction roster to enable player mapping.</span>}
                  {!rosterTeamOptions.length && <span>No app teams are available yet. Add the tournament teams before mapping CricHeroes squads.</span>}
                </section>
              );
            })}
          </div>
        )}
      </details>

      <details className="scoring-admin__sync-console">
        <summary>Extension feed console <span>{logs.length} entries</span></summary>
        <div className="scoring-admin__sync-console-actions">
          <button className="scoring-admin__sync-clear" type="button" onClick={clearLogs} disabled={logs.length === 0}>Clear logs</button>
        </div>
        <div className="scoring-admin__sync-console-output" role="log" aria-live="polite">
          {logs.map((entry, index) => (
            <div key={`${entry.timestamp}-${index}`}>
              <time>{new Date(entry.timestamp).toLocaleTimeString()}</time>
              <span>{entry.message}</span>
            </div>
          ))}
        </div>
        {!source && <p className={bridgeReady ? 'is-connected' : ''}>
          {bridgeReady
            ? 'Extension connected. Open a CricHeroes scorecard tab; score details will appear here when a feed arrives.'
            : 'Waiting for the extension bridge. Confirm the extension is enabled and reload this app tab.'}
        </p>}
      </details>

      <details className="scoring-admin__sync-console">
        <summary>Commentary catch-up queue <span>Innings {source?.inningsNumber || '—'} · {source?.battingTeam || 'waiting'} · {commentaryHistory.length} deliveries</span></summary>
        <div className="scoring-admin__sync-console-output" role="log">
          {commentaryHistory.map(delivery => (
            <div key={delivery.key}>
              <time>{delivery.over}.{delivery.ball}</time>
              <span>{delivery.bowler} to {delivery.batter}: {delivery.text}</span>
            </div>
          ))}
          {commentaryHistory.length === 0 && <span>No over.ball commentary markers found yet.</span>}
        </div>
      </details>

      <div className="scoring-admin__mapping-table">
        <div className="scoring-admin__mapping-head"><span>CricHeroes team</span><span>App team</span></div>
        {[
          { label: 'Batting team', sourceName: source?.battingTeam || '' },
          { label: 'Bowling team', sourceName: source?.bowlingTeam || '' },
        ].map(row => {
          const teamOptions = match ? [match.teamA, match.teamB] : teams;
          const exactTeamId = match && normalizeCricHeroesName(match.teamA.name) === normalizeCricHeroesName(row.sourceName)
            ? match.teamA.id
            : match && normalizeCricHeroesName(match.teamB.name) === normalizeCricHeroesName(row.sourceName)
              ? match.teamB.id
              : '';
          const value = nameMappings.teamAliases[normalizeCricHeroesName(row.sourceName)] || exactTeamId;
          return (
            <div className="scoring-admin__mapping-row" key={row.label}>
              <div className="scoring-admin__mapping-source"><span>{row.label}</span><strong>{row.sourceName || 'Waiting for team name'}</strong></div>
              <select
                className="scoring-admin__select"
                value={value}
                onChange={event => saveAlias('teamAliases', row.sourceName, event.target.value)}
                aria-label={`Map CricHeroes ${row.label.toLowerCase()} to app team`}
                disabled={!teamOptions.length || !row.sourceName}
              >
                <option value="">Select app team</option>
                {teamOptions.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>
            </div>
          );
        })}
      </div>

      <label className="scoring-admin__checkbox-row">
        <input type="checkbox" checked={mapFullSquad} onChange={event => {
          setMapFullSquad(event.target.checked);
          localStorage.setItem(fullSquadPreferenceKey, String(event.target.checked));
        }} />
        <span>Enable full squad mapping (all batters and bowlers returned by CricHeroes)</span>
      </label>
      <div className="scoring-admin__mapping-table">
        <div className="scoring-admin__mapping-head"><span>CricHeroes player</span><span>App player</span></div>
        {[...playerRows.values()].map(row => {
          const players = playersForSide(row.side);
          const scopeTeamId = row.side === 'teamA' ? match?.teamA.id : row.side === 'teamB' ? match?.teamB.id : undefined;
          const aliasId = resolveCricHeroesPlayerAlias(nameMappings, row.sourceName, scopeTeamId);
          const exactId = findExactPlayer(row.sourceName, players);
          const legacyId = row.legacyKey ? legacyMappings[row.legacyKey] : '';
          const mappedPlayerId = [aliasId, legacyId, exactId].find(id => id && players.some(player => player.playerId === id)) || '';
          return (
            <div className="scoring-admin__mapping-row" key={row.key}>
              <div className="scoring-admin__mapping-source"><span>{row.label}</span><strong>{row.sourceName}</strong></div>
              <select
                className="scoring-admin__select"
                value={mappedPlayerId}
                onChange={event => saveAlias('playerAliases', row.sourceName, event.target.value, row.legacyKey, scopeTeamId)}
                aria-label={`Map CricHeroes ${row.label.toLowerCase()} ${row.sourceName} to app player`}
                disabled={!match || !players.length}
              >
                <option value="">Select app player</option>
                {players.map(player => <option key={player.playerId} value={player.playerId}>{player.playerName}</option>)}
              </select>
            </div>
          );
        })}
        {playerRows.size === 0 && <p className="scoring-admin__sync-empty">Waiting for CricHeroes player names. Enable full squad mapping to map all names in the scorecard.</p>}
      </div>
      {!match && <p className="scoring-admin__sync-empty">Select a match above to map CricHeroes team and player names. Live feed details continue to appear in the log.</p>}
      {match && !battingSide && source && (
        <p className="scoring-admin__sync-empty">Map the CricHeroes batting and bowling teams above to filter player choices to each team.</p>
      )}
      {match && allRosterPlayers.length === 0 && (
        <p className="scoring-admin__sync-empty">No roster players found for this match. Add match lineups or assign auction players to both teams.</p>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// CRICHEROES READER PANEL — read an external scorecard URL into our scorer
// ═══════════════════════════════════════════════════════════════════════════════

function PreMatchCricHeroesTeamMappingCard({ team, sideLabel, players, teamAliases, playerAliases, onSaveTeamAlias, onRemoveTeamAlias, onSavePlayerAlias, onRemovePlayerAlias }: Readonly<{
  team: { id: string; name: string };
  sideLabel: string;
  players: MatchSquadPlayer[];
  teamAliases: string[];
  playerAliases: Array<{ sourceName: string; playerId: string }>;
  onSaveTeamAlias: (sourceName: string) => void;
  onRemoveTeamAlias: (sourceName: string) => void;
  onSavePlayerAlias: (sourceName: string, playerId: string) => void;
  onRemovePlayerAlias: (sourceName: string) => void;
}>) {
  const [sourceTeamName, setSourceTeamName] = useState('');
  const [sourcePlayerName, setSourcePlayerName] = useState('');
  const [appPlayerId, setAppPlayerId] = useState('');

  return (
    <section className="scoring-admin__prematch-team-card">
      <header className="scoring-admin__prematch-team-header">
        <span>{sideLabel}</span>
        <strong>{team.name}</strong>
      </header>
      <div className="scoring-admin__prematch-team-fields">
        <div className="scoring-admin__prematch-team-alias-form">
          <label className="scoring-admin__field">
            <span className="scoring-admin__field-label">CricHeroes team name</span>
            <input className="scoring-admin__input" value={sourceTeamName} onChange={event => setSourceTeamName(event.target.value)} placeholder="Exact team label from CricHeroes" />
          </label>
          <button className="scoring-admin__btn scoring-admin__btn--secondary" type="button" disabled={!sourceTeamName.trim()} onClick={() => {
            onSaveTeamAlias(sourceTeamName);
            setSourceTeamName('');
          }}>Save team mapping</button>
        </div>
        <div className="scoring-admin__prematch-player-alias-form">
          <label className="scoring-admin__field">
            <span className="scoring-admin__field-label">CricHeroes player name</span>
            <input className="scoring-admin__input" value={sourcePlayerName} onChange={event => setSourcePlayerName(event.target.value)} placeholder="Exact player display name" />
          </label>
          <label className="scoring-admin__field">
            <span className="scoring-admin__field-label">App player</span>
            <select className="scoring-admin__select" value={appPlayerId} onChange={event => setAppPlayerId(event.target.value)} disabled={!players.length}>
              <option value="">Select player</option>
              {players.map(player => <option key={player.playerId} value={player.playerId}>{player.playerName}</option>)}
            </select>
          </label>
          <button className="scoring-admin__btn scoring-admin__btn--primary" type="button" disabled={!sourcePlayerName.trim() || !appPlayerId} onClick={() => {
            onSavePlayerAlias(sourcePlayerName, appPlayerId);
            setSourcePlayerName('');
            setAppPlayerId('');
          }}>Save player mapping</button>
        </div>
      </div>
      {(teamAliases.length > 0 || playerAliases.length > 0) && (
        <div className="scoring-admin__prematch-saved-mappings">
          {teamAliases.map(alias => (
            <div className="scoring-admin__prematch-saved-row" key={`team-${alias}`}>
              <div><small>CricHeroes team</small><strong>{alias}</strong></div>
              <span>{team.name}</span>
              <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" type="button" onClick={() => onRemoveTeamAlias(alias)}>Remove</button>
            </div>
          ))}
          {playerAliases.map(alias => (
            <div className="scoring-admin__prematch-saved-row" key={`player-${alias.sourceName}`}>
              <div><small>CricHeroes player</small><strong>{alias.sourceName}</strong></div>
              <span>{players.find(player => player.playerId === alias.playerId)?.playerName || alias.playerId}</span>
              <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" type="button" onClick={() => onRemovePlayerAlias(alias.sourceName)}>Remove</button>
            </div>
          ))}
        </div>
      )}
      {!players.length && <p className="scoring-admin__sync-empty">Add this team’s lineup or auction roster to configure player mappings. The team name mapping can still be saved now.</p>}
    </section>
  );
}

function CricHeroesReaderPanel({ matches, configs, setConfigs, onFeedback }: Readonly<{
  matches: MatchSetup[];
  configs: Record<string, MatchScoringConfig>;
  setConfigs: React.Dispatch<React.SetStateAction<Record<string, MatchScoringConfig>>>;
  onFeedback: (msg: string) => void;
}>) {
  const [targetMatchId, setTargetMatchId] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<CricHeroesSnapshot | null>(null);
  const [error, setError] = useState('');
  const [readLog, setReadLog] = useState<string[]>([]);
  const [inningsIndex, setInningsIndex] = useState(0);

  const targetMatch = matches.find(m => m.id === targetMatchId);

  const appendReadLog = (message: string) => {
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setReadLog(prev => [...prev, `${stamp} • ${message}`]);
  };

  useEffect(() => {
    if (!targetMatchId) return;
    const cfg = configs[targetMatchId];
    if (cfg?.externalMatchUrl) setSourceUrl(cfg.externalMatchUrl);
    if (cfg?.proxyBaseUrl) setProxyUrl(cfg.proxyBaseUrl);
  }, [targetMatchId, configs]);

  const handleRead = async () => {
    setError('');
    setSnapshot(null);
    setReadLog([]);
    appendReadLog('Validating CricHeroes URL');
    if (!isValidCricHeroesUrl(sourceUrl)) {
      setError('Enter a full CricHeroes scorecard URL, e.g. https://cricheroes.com/scorecard/26660839/...');
      appendReadLog('URL validation failed — missing match ID or scorecard pattern');
      return;
    }
    appendReadLog(`Using match URL: ${sourceUrl.trim()}`);
    setBusy(true);
    try {
      if (proxyUrl.trim()) {
        appendReadLog(`Using custom proxy: ${proxyUrl.trim()}`);
      } else {
        appendReadLog('No custom proxy set — falling back to public CricHeroes proxy sequence');
      }
      cricHeroesReader.setPreferredProxy(proxyUrl);
      appendReadLog('Fetching public scorecard page...');
      const result = await cricHeroesReader.readScorecard(sourceUrl.trim());
      appendReadLog(`Fetch succeeded. Parsed ${result.innings.length} innings via ${result.parseMode}.`);
      setSnapshot(result);
      setInningsIndex(0);
      onFeedback(`Read ${result.innings.length} innings from CricHeroes`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendReadLog(`Read failed: ${message}`);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    if (!snapshot || !targetMatch) return;
    setReadLog(prev => [...prev, `${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} • Applying selected innings to ${targetMatch.teamA.name} vs ${targetMatch.teamB.name}`]);
    setBusy(true);
    try {
      const live = cricHeroesReader.toLiveScore(snapshot, {
        matchId: targetMatch.id,
        teamAId: targetMatch.teamA.id,
        teamAName: targetMatch.teamA.name,
        teamBId: targetMatch.teamB.id,
        teamBName: targetMatch.teamB.name,
        maxOvers: targetMatch.maxOvers,
      }, inningsIndex);

      if (!live) {
        const message = 'Selected innings could not be mapped to this match.';
        appendReadLog(message);
        setError(message);
        return;
      }

      appendReadLog(`Mapped innings ${inningsIndex + 1} to the live scorer payload.`);
      await scoringService.saveLiveScore(targetMatch.id, live);
      appendReadLog('Saved live score to the match.');

      const config: MatchScoringConfig = {
        ...(configs[targetMatch.id] || { provider: 'cricheroes' }),
        provider: 'cricheroes',
        externalMatchId: snapshot.sourceMatchId,
        externalMatchUrl: snapshot.sourceUrl,
        proxyBaseUrl: proxyUrl || undefined,
      };
      await scoringService.configureMatchScoring(targetMatch.id, config);
      setConfigs(prev => ({ ...prev, [targetMatch.id]: config }));
      appendReadLog('Config saved and match is now linked to CricHeroes.');

      onFeedback('CricHeroes score applied to the live scorecard');
    } catch (err) {
      const message = `Failed to apply: ${String(err)}`;
      appendReadLog(message);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="scoring-admin__form-card" style={{ marginTop: '1.5rem' }}>
      <h3 className="scoring-admin__subsection-title">📥 CricHeroes Score Reader</h3>
      <p className="scoring-admin__hint">
        Paste a public CricHeroes scorecard URL, read the live score, then apply it onto one of your matches.
        The page is fetched through a CORS proxy — set your own proxy below if the public ones are rate-limited.
      </p>

      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
          <label htmlFor="ch-url">CricHeroes Scorecard URL</label>
          <input
            id="ch-url"
            className="scoring-admin__input"
            value={sourceUrl}
            onChange={e => setSourceUrl(e.target.value)}
            placeholder="https://cricheroes.com/scorecard/26660839/.../summary"
          />
        </div>

        <div className="scoring-admin__field">
          <label htmlFor="ch-target">Apply To Match</label>
          <select
            id="ch-target"
            className="scoring-admin__select"
            value={targetMatchId}
            onChange={e => setTargetMatchId(e.target.value)}
          >
            <option value="">— Select match —</option>
            {matches.map(m => (
              <option key={m.id} value={m.id}>{m.teamA.name} vs {m.teamB.name} ({m.status})</option>
            ))}
          </select>
        </div>

        <div className="scoring-admin__field">
          <label htmlFor="ch-proxy">Custom CORS Proxy (optional)</label>
          <input
            id="ch-proxy"
            className="scoring-admin__input"
            value={proxyUrl}
            onChange={e => setProxyUrl(e.target.value)}
            placeholder="https://your-proxy/?url={url}"
          />
        </div>
      </div>

      {readLog.length > 0 && (
        <div style={{ marginTop: '1rem', marginBottom: '0.75rem', padding: '0.75rem 0.9rem', borderRadius: '10px', background: '#111827', border: '1px solid rgba(148,163,184,0.25)', color: '#e5e7eb' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
            <strong style={{ fontSize: '0.8rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#93c5fd' }}>Read log</strong>
            {busy && <span style={{ fontSize: '0.72rem', color: '#fbbf24' }}>Working…</span>}
          </div>
          <div style={{ display: 'grid', gap: '0.35rem', fontSize: '0.78rem', lineHeight: 1.5, maxHeight: '180px', overflowY: 'auto' }}>
            {readLog.map((entry, index) => (
              <div key={`${entry}-${index}`} style={{ color: entry.includes('failed') || entry.includes('Failed') ? '#fca5a5' : entry.includes('success') || entry.includes('saved') || entry.includes('Config saved') ? '#86efac' : '#dbeafe' }}>
                {entry}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="scoring-admin__form-actions">
        <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={handleRead} disabled={busy}>
          {busy ? 'Reading…' : 'Read Scorecard'}
        </button>
        <button
          className="scoring-admin__btn scoring-admin__btn--primary"
          onClick={handleApply}
          disabled={busy || !snapshot || !targetMatch}
        >
          <IoSave size={16} /> Apply To Scorer
        </button>
      </div>

      {error && <p className="scoring-admin__hint" style={{ color: '#f87171' }}>{error}</p>}

      {snapshot && (
        <div style={{ marginTop: '0.9rem' }}>
          <p className="scoring-admin__hint">
            <strong>{snapshot.title}</strong> — parsed via {snapshot.parseMode}
            {snapshot.venue ? ` · ${snapshot.venue}` : ''}
          </p>
          {snapshot.warnings.map(w => (
            <p key={w} className="scoring-admin__hint" style={{ color: '#fbbf24' }}>⚠ {w}</p>
          ))}

          {snapshot.innings.map((inn, i) => (
            <label key={`${inn.teamName}-${i}`} className="scoring-admin__ch-innings">
              <input
                type="radio"
                name="ch-innings"
                checked={inningsIndex === i}
                onChange={() => setInningsIndex(i)}
              />
              <span>
                <strong>{inn.teamName}</strong> {inn.runs}/{inn.wickets} ({inn.overs} ov)
                {' · '}{inn.batsmen.length} batters, {inn.bowlers.length} bowlers
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ADS TAB
// ═══════════════════════════════════════════════════════════════════════════════

function AdsTab({ ads, onFeedback }: {
  ads: ScoringAd[];
  onFeedback: (msg: string) => void;
}) {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: '', imageUrl: '', position: 'l-banner' as ScoringAd['position'], durationSeconds: 15 });

  const handleSave = async () => {
    if (!form.name || !form.imageUrl) { onFeedback('Name and image are required'); return; }
    try {
      const ad: ScoringAd = {
        id: `ad_${Date.now()}`,
        name: form.name,
        imageUrl: form.imageUrl,
        position: form.position,
        durationSeconds: form.durationSeconds,
        active: true,
        order: ads.length,
      };
      await scoringService.saveAd(ad);
      onFeedback('Ad saved');
      setForm({ name: '', imageUrl: '', position: 'l-banner', durationSeconds: 15 });
      setShowForm(false);
    } catch {
      onFeedback('Failed to save ad');
    }
  };

  const handleDelete = async (adId: string) => {
    try {
      await scoringService.deleteAd(adId);
      onFeedback('Ad deleted');
    } catch {
      onFeedback('Failed to delete ad');
    }
  };

  const handleToggle = async (ad: ScoringAd) => {
    try {
      await scoringService.saveAd({ ...ad, active: !ad.active });
    } catch {
      onFeedback('Failed to toggle ad');
    }
  };

  return (
    <div className="scoring-admin__section">
      <div className="scoring-admin__section-header">
        <h2>Broadcast Ads</h2>
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={() => setShowForm(!showForm)}>
          <IoAdd size={16} /> {showForm ? 'Cancel' : 'Add Ad'}
        </button>
      </div>

      {showForm && (
        <div className="scoring-admin__form-card">
          <div className="scoring-admin__form-grid">
            <div className="scoring-admin__field">
              <label>Name</label>
              <input type="text" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Ad name" className="scoring-admin__input" />
            </div>
            <div className="scoring-admin__field">
              <label>Image URL</label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input type="text" value={form.imageUrl} onChange={e => setForm(f => ({ ...f, imageUrl: e.target.value }))} placeholder="https://..." className="scoring-admin__input" style={{ flex: 1 }} />
                <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                  Upload
                  <input type="file" accept="image/*" style={{ display: 'none' }} onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const url = await uploadFileToStorage(file, `media/scoring/ads/${Date.now()}`);
                      setForm(f => ({ ...f, imageUrl: url }));
                    } catch { onFeedback('Upload failed'); }
                  }} />
                </label>
              </div>
            </div>
            <div className="scoring-admin__field">
              <label>Position</label>
              <select value={form.position} onChange={e => setForm(f => ({ ...f, position: e.target.value as ScoringAd['position'] }))} className="scoring-admin__select">
                <option value="l-banner">L-Banner</option>
                <option value="bottom-strip">Bottom Strip</option>
                <option value="break">Break / Boundary</option>
              </select>
            </div>
            <div className="scoring-admin__field">
              <label>Duration (seconds)</label>
              <input type="number" min={5} max={120} value={form.durationSeconds} onChange={e => setForm(f => ({ ...f, durationSeconds: Number(e.target.value) }))} className="scoring-admin__input" />
            </div>
          </div>
          <div className="scoring-admin__form-actions">
            <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave}><IoSave size={16} /> Save Ad</button>
          </div>
        </div>
      )}

      <div className="scoring-admin__ad-list">
        {ads.length === 0 && <div className="scoring-admin__empty">No ads configured. Ads will appear as L-banners and during boundary celebrations.</div>}
        {ads.map(ad => (
          <div key={ad.id} className="scoring-admin__ad-card">
            {ad.imageUrl && <img src={ad.imageUrl} alt={ad.name} className="scoring-admin__ad-preview" />}
            <div className="scoring-admin__ad-info">
              <span className="scoring-admin__ad-name">{ad.name}</span>
              <span className="scoring-admin__ad-meta">{ad.position} · {ad.durationSeconds}s</span>
            </div>
            <div className="scoring-admin__ad-actions">
              <button
                className={`scoring-admin__btn scoring-admin__btn--sm ${ad.active ? 'scoring-admin__btn--success' : ''}`}
                onClick={() => handleToggle(ad)}
              >
                {ad.active ? 'Active' : 'Inactive'}
              </button>
              <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" onClick={() => handleDelete(ad.id)}>
                <IoTrash size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// OVERLAY TAB — Logos, branding, broadcast partner
// ═══════════════════════════════════════════════════════════════════════════════

function OverlayTab({ config, setConfig, onFeedback }: {
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  onFeedback: (msg: string) => void;
}) {
  const handleSave = async () => {
    try {
      // Ensure service is initialized before saving
      if (!realtimeSync.getDatabase()) {
        await realtimeSync.ensureInitialized();
        const db = realtimeSync.getDatabase();
        if (db) scoringService.initialize(db, tenantPath('scoring'));
      }
      await scoringService.saveOverlayConfig(config);
      onFeedback('Overlay config saved');
    } catch (err) {
      onFeedback(`Failed to save overlay config: ${String(err)}`);
    }
  };

  const handleUpload = async (file: File, field: keyof ScoringOverlayConfig) => {
    try {
      const url = await uploadFileToStorage(file, `media/scoring/overlay/${field}-${Date.now()}`);
      setConfig({ ...config, [field]: url });
    } catch {
      onFeedback('Upload failed');
    }
  };

  return (
    <div className="scoring-admin__section">
      <div className="scoring-admin__section-header">
        <h2>Overlay Branding</h2>
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave}>
          <IoSave size={16} /> Save Config
        </button>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">🏆 Tournament (Top-Left)</h3>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label>Tournament Name</label>
            <input type="text" value={config.tournamentName || ''} onChange={e => setConfig({ ...config, tournamentName: e.target.value })} placeholder="Tournament name" className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Tournament Logo</label>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="text" value={config.tournamentLogo || ''} onChange={e => setConfig({ ...config, tournamentLogo: e.target.value })} placeholder="Logo URL" className="scoring-admin__input" style={{ flex: 1 }} />
              <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                Upload
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0], 'tournamentLogo'); }} />
              </label>
              {config.tournamentLogo && <img src={config.tournamentLogo} alt="" style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'contain' }} />}
            </div>
          </div>
        </div>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">⭐ Title Sponsor</h3>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label>Sponsor Name</label>
            <input type="text" value={config.titleSponsorName || ''} onChange={e => setConfig({ ...config, titleSponsorName: e.target.value })} placeholder="Sponsor name" className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Sponsor Logo</label>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="text" value={config.titleSponsorLogo || ''} onChange={e => setConfig({ ...config, titleSponsorLogo: e.target.value })} placeholder="Logo URL" className="scoring-admin__input" style={{ flex: 1 }} />
              <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                Upload
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0], 'titleSponsorLogo'); }} />
              </label>
              {config.titleSponsorLogo && <img src={config.titleSponsorLogo} alt="" style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'contain' }} />}
            </div>
          </div>
        </div>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">📡 Broadcasting Partner (Top-Right + LIVE)</h3>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label>Partner Name</label>
            <input type="text" value={config.broadcastPartnerName || ''} onChange={e => setConfig({ ...config, broadcastPartnerName: e.target.value })} placeholder="Partner name" className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Partner Logo</label>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="text" value={config.broadcastPartnerLogo || ''} onChange={e => setConfig({ ...config, broadcastPartnerLogo: e.target.value })} placeholder="Logo URL" className="scoring-admin__input" style={{ flex: 1 }} />
              <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                Upload
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0], 'broadcastPartnerLogo'); }} />
              </label>
              {config.broadcastPartnerLogo && <img src={config.broadcastPartnerLogo} alt="" style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'contain' }} />}
            </div>
          </div>
          <div className="scoring-admin__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input type="checkbox" checked={config.showLiveBadge} onChange={e => setConfig({ ...config, showLiveBadge: e.target.checked })} />
              Show LIVE badge
            </label>
          </div>
          <div className="scoring-admin__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input type="checkbox" checked={config.enableKeyboardShortcuts} onChange={e => setConfig({ ...config, enableKeyboardShortcuts: e.target.checked })} />
              Enable overlay keyboard shortcuts
            </label>
          </div>
          <div className="scoring-admin__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input type="checkbox" checked={config.autoOverlayEnabled} onChange={e => setConfig({ ...config, autoOverlayEnabled: e.target.checked })} />
              Auto-rotate scorecard/stats overlays
            </label>
          </div>
          <div className="scoring-admin__field">
            <label>Auto-rotate interval (seconds)</label>
            <input
              type="number"
              min={10}
              max={120}
              value={config.autoOverlayIntervalSeconds}
              onChange={e => setConfig({ ...config, autoOverlayIntervalSeconds: Number(e.target.value) || 30 })}
              className="scoring-admin__input"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ANIMATIONS TAB
// ═══════════════════════════════════════════════════════════════════════════════

function AnimationsTab({ config, setConfig, onFeedback }: {
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  onFeedback: (msg: string) => void;
}) {
  const [newQ, setNewQ] = useState({ text: '', options: '', duration: 10 });
  const [liveCommentSettings, setLiveCommentSettings] = useState<LiveCommentSettings>(DEFAULT_LIVE_COMMENT_SETTINGS);
  const [savingLiveComments, setSavingLiveComments] = useState(false);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    const subscribe = async () => {
      try {
        await realtimeSync.ensureInitialized();
        const db = realtimeSync.getDatabase();
        if (!db || cancelled) return;
        liveCommentService.initialize(db, tenantPath('scoring'));
        unsubscribe = liveCommentService.subscribeSettings(settings => {
          if (!cancelled) setLiveCommentSettings(settings);
        });
      } catch { /* the admin page will show defaults until the database is available */ }
    };
    void subscribe();
    return () => { cancelled = true; unsubscribe?.(); };
  }, []);

  // Safe access to liveQuestions (may be undefined from Firebase)
  const liveQuestions = config.liveQuestions || [];

  // Default animation configs
  const DEFAULT_FOUR_ANIMATION: AnimationConfig = {
    type: 'css', enabled: true, durationMs: 3000, text: 'FOUR!', color: '#22c55e', scale: 1,
  };
  const DEFAULT_SIX_ANIMATION: AnimationConfig = {
    type: 'css', enabled: true, durationMs: 4000, text: 'SIX!', color: '#8b5cf6', scale: 1.2,
  };
  const DEFAULT_WICKET_ANIMATION: AnimationConfig = {
    type: 'css', enabled: true, durationMs: 4000, text: 'OUT!', color: '#ef4444', scale: 1,
  };
  const DEFAULT_DUCK_ANIMATION: AnimationConfig = {
    type: 'css', enabled: true, durationMs: 5000, text: 'DUCK OUT!', color: '#fbbf24', scale: 1,
  };
  const DEFAULT_HATTRICK_ANIMATION: AnimationConfig = {
    type: 'css', enabled: true, durationMs: 8000, text: 'HAT-TRICK!', color: '#fbbf24', scale: 1,
  };

  const fourAnim = config.fourAnimation || DEFAULT_FOUR_ANIMATION;
  const sixAnim = config.sixAnimation || DEFAULT_SIX_ANIMATION;
  const wicketAnim = config.wicketAnimation || DEFAULT_WICKET_ANIMATION;
  const duckAnim = config.duckOutAnimation || DEFAULT_DUCK_ANIMATION;
  const hatTrickAnim = config.hatTrickAnimation || DEFAULT_HATTRICK_ANIMATION;

  const handleSave = async () => {
    try {
      // Ensure service is initialized before saving
      if (!realtimeSync.getDatabase()) {
        await realtimeSync.ensureInitialized();
        const db = realtimeSync.getDatabase();
        if (db) scoringService.initialize(db, tenantPath('scoring'));
      }
      await scoringService.saveOverlayConfig(config);
      onFeedback('Animation config saved');
    } catch (err) {
      onFeedback(`Failed to save: ${String(err)}`);
    }
  };

  const addQuestion = () => {
    if (!newQ.text.trim()) { onFeedback('Question text is required'); return; }
    const question: LiveQuestion = {
      id: `q_${Date.now()}`,
      text: newQ.text.trim(),
      options: newQ.options ? newQ.options.split(',').map(o => o.trim()).filter(Boolean) : undefined,
      duration: newQ.duration,
    };
    setConfig({ ...config, liveQuestions: [...liveQuestions, question] });
    setNewQ({ text: '', options: '', duration: 10 });
  };

  const removeQuestion = (id: string) => {
    setConfig({ ...config, liveQuestions: liveQuestions.filter(q => q.id !== id) });
  };

  const saveLiveCommentSettings = async () => {
    setSavingLiveComments(true);
    try {
      await liveCommentService.saveSettings({
        ...liveCommentSettings,
        displayDurationSeconds: Math.max(3, Math.min(60, Number(liveCommentSettings.displayDurationSeconds) || 8)),
        youtubeClientId: liveCommentSettings.youtubeClientId?.trim() || undefined,
        youtubeVideoId: liveCommentSettings.youtubeVideoId?.trim() || undefined,
      });
      onFeedback('Audience comment settings saved');
    } catch (err) {
      onFeedback(`Could not save audience settings: ${String(err)}`);
    } finally {
      setSavingLiveComments(false);
    }
  };

  const handleUpload = async (file: File, field: string) => {
    try {
      const url = await uploadFileToStorage(file, `media/scoring/animations/${field}-${Date.now()}`);
      // Check if field is an animation config key
      if (field === 'fourAnimation' || field === 'sixAnimation' || field === 'wicketAnimation') {
        const existing = config[field] || (field === 'fourAnimation' ? fourAnim : field === 'sixAnimation' ? sixAnim : wicketAnim);
        setConfig({ ...config, [field]: { ...existing, mediaUrl: url } });
      } else {
        setConfig({ ...config, [field]: url });
      }
      onFeedback('Upload successful');
    } catch {
      onFeedback('Upload failed');
    }
  };

  return (
    <div className="scoring-admin__section">
      <div className="scoring-admin__section-header">
        <h2>Overlay Animations</h2>
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave}>
          <IoSave size={16} /> Save
        </button>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">⚡ Animation Toggles</h3>
        <div className="scoring-admin__toggle-grid">
          {[
            { key: 'enableBoundaryAnimation' as const, label: '4️⃣ Boundary (Four) Animation', shortcut: '4' },
            { key: 'enableSixerAnimation' as const, label: '6️⃣ Sixer Animation', shortcut: '6' },
            { key: 'enableWicketAnimation' as const, label: '🏏 Wicket Alert', shortcut: 'W' },
            { key: 'enableDuckOutAnimation' as const, label: '🦆 Duck Out Overlay', shortcut: 'D' },
            { key: 'enableHatTrickAnimation' as const, label: '🎩 Hat-Trick Celebration', shortcut: 'H' },
          ].map(item => (
            <label key={item.key} className="scoring-admin__toggle-label">
              <input
                type="checkbox"
                checked={config[item.key]}
                onChange={e => setConfig({ ...config, [item.key]: e.target.checked })}
              />
              <span>{item.label}</span>
              <kbd className="scoring-admin__kbd">{item.shortcut}</kbd>
            </label>
          ))}
        </div>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">🎨 Custom Animation Assets</h3>
        <p className="scoring-admin__hint">Upload custom images for overlay animations. Leave blank for default CSS animations.</p>
        <div className="scoring-admin__form-grid">
          {[
            { field: 'duckOutImageUrl' as const, label: 'Duck Out Image' },
            { field: 'hatTrickImageUrl' as const, label: 'Hat-Trick Image' },
            { field: 'wicketImageUrl' as const, label: 'Wicket Alert Image' },
          ].map(item => (
            <div key={item.field} className="scoring-admin__field">
              <label>{item.label}</label>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                <input
                  type="text"
                  value={(config[item.field] as string) || ''}
                  onChange={e => setConfig({ ...config, [item.field]: e.target.value })}
                  placeholder="Image URL"
                  className="scoring-admin__input"
                  style={{ flex: 1 }}
                />
                <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                  Upload
                  <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0], item.field); }} />
                </label>
                {config[item.field] && <img src={config[item.field] as string} alt="" style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'contain' }} />}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Per-event Animation Configs */}
      {([
        { key: 'fourAnimation' as const, label: '4️⃣ Four (Boundary) Animation', defaults: fourAnim },
        { key: 'sixAnimation' as const, label: '6️⃣ Six (Maximum) Animation', defaults: sixAnim },
        { key: 'wicketAnimation' as const, label: '🏏 Wicket (Out) Animation', defaults: wicketAnim },
        { key: 'duckOutAnimation' as const, label: '🦆 Duck Out Animation', defaults: duckAnim },
        { key: 'hatTrickAnimation' as const, label: '🎩 Hat-Trick Animation', defaults: hatTrickAnim },
      ]).map(section => {
        const anim = config[section.key] || section.defaults;
        const updateAnim = (patch: Partial<AnimationConfig>) => {
          setConfig({ ...config, [section.key]: { ...anim, ...patch } });
        };
        const isCustom = anim.type !== 'css';
        return (
          <div key={section.key} className="scoring-admin__form-card">
            <h3 className="scoring-admin__subsection-title">{section.label}</h3>
            <div className="scoring-admin__form-grid">
              <div className="scoring-admin__field">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input type="checkbox" checked={anim.enabled} onChange={e => updateAnim({ enabled: e.target.checked })} />
                  Enabled
                </label>
              </div>

              <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                <label>Automatic OBS Action</label>
                <select
                  value={anim.actionMode || 'animation'}
                  onChange={e => updateAnim({ actionMode: e.target.value as AnimationConfig['actionMode'] })}
                  className="scoring-admin__select"
                >
                  <option value="animation">Animation only</option>
                  <option value="animation_and_obs">Animation, then OBS action</option>
                  <option value="obs_only">OBS action only</option>
                </select>
              </div>
              {anim.actionMode && anim.actionMode !== 'animation' && (
                <>
                  <div className="scoring-admin__field">
                    <label>OBS Action Button</label>
                    <select
                      value={anim.obsActionButtonId || ''}
                      onChange={e => updateAnim({ obsActionButtonId: e.target.value || undefined })}
                      className="scoring-admin__select"
                    >
                      <option value="">Select an OBS button</option>
                      {(config.obsReplayConfig?.buttons || []).map(button => (
                        <option key={button.id} value={button.id}>{button.label}{button.action === 'series' ? ' · Series' : ''}</option>
                      ))}
                    </select>
                    {(config.obsReplayConfig?.buttons || []).length === 0 && (
                      <span className="scoring-admin__hint">Create buttons or OBS series in OBS WebSocket &amp; Replay Control first.</span>
                    )}
                  </div>
                  {anim.actionMode === 'animation_and_obs' && (
                    <span className="scoring-admin__hint" style={{ gridColumn: '1 / -1' }}>
                      The OBS action runs automatically when this animation's Duration ends.
                    </span>
                  )}
                </>
              )}

              {/* Radio: Default vs Custom Upload */}
              <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                <label style={{ fontWeight: 600, marginBottom: '0.4rem', display: 'block' }}>Animation Source</label>
                <div style={{ display: 'flex', gap: '1.5rem' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
                    <input type="radio" name={`${section.key}_source`} checked={!isCustom} onChange={() => updateAnim({ type: 'css', mediaUrl: undefined, chromaKeyEnabled: false })} />
                    <span>Default (CSS Animation)</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
                    <input type="radio" name={`${section.key}_source`} checked={isCustom} onChange={() => updateAnim({ type: 'video' })} />
                    <span>Custom Upload (Video Overlay)</span>
                  </label>
                </div>
              </div>

              <div className="scoring-admin__field">
                <label>Duration (ms)</label>
                <input type="number" min={500} max={10000} step={100} value={anim.durationMs} onChange={e => updateAnim({ durationMs: Number(e.target.value) })} className="scoring-admin__input" />
              </div>
              {isCustom && (anim.type === 'image' || anim.type === 'video') && (
                <div className="scoring-admin__field">
                  <label>GIF / Video Speed ({(anim.playbackSpeed || 1).toFixed(2)}×)</label>
                  <input type="range" min={0.5} max={4} step={0.25} value={anim.playbackSpeed || 1} onChange={e => updateAnim({ playbackSpeed: Number(e.target.value) })} />
                  <small className="scoring-admin__hint">1× is original speed; higher values play faster.</small>
                </div>
              )}
              <div className="scoring-admin__field">
                <label>Display Text</label>
                <input type="text" value={anim.text || ''} onChange={e => updateAnim({ text: e.target.value })} placeholder="e.g. FOUR!" className="scoring-admin__input" />
              </div>
              <div className="scoring-admin__field">
                <label>Accent Color</label>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <input type="color" value={anim.color || '#22c55e'} onChange={e => updateAnim({ color: e.target.value })} />
                  <span className="scoring-admin__hint">{anim.color || '#22c55e'}</span>
                </div>
              </div>
              <div className="scoring-admin__field">
                <label>Scale ({(anim.scale || 1).toFixed(1)}x)</label>
                <input type="range" min={0.5} max={5} step={0.1} value={anim.scale || 1} onChange={e => updateAnim({ scale: Number(e.target.value) })} />
              </div>

              {/* Custom Upload Section */}
              {isCustom && (
                <>
                  <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                    <label>Upload Type</label>
                    <select value={anim.type} onChange={e => updateAnim({ type: e.target.value as AnimationConfig['type'] })} className="scoring-admin__select">
                      <option value="video">Video (.webm / .mp4)</option>
                      <option value="image">Image (.png / .gif)</option>
                      <option value="lottie">Lottie JSON</option>
                    </select>
                  </div>
                  <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                    <label>Media URL</label>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                      <input type="text" value={anim.mediaUrl || ''} onChange={e => updateAnim({ mediaUrl: e.target.value })} placeholder={anim.type === 'lottie' ? 'Lottie JSON URL' : anim.type === 'video' ? 'Video URL (.webm / .mp4)' : 'Image URL (.png / .gif)'} className="scoring-admin__input" style={{ flex: 1 }} />
                      <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                        Upload
                        <input type="file" accept={anim.type === 'video' ? 'video/*' : anim.type === 'lottie' ? 'application/json' : 'image/*'} style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUpload(e.target.files[0], section.key).then(() => {}).catch(() => {}); }} />
                      </label>
                    </div>
                  </div>

                  {/* Chroma Key Settings */}
                  {anim.type === 'video' && (
                    <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                      <label style={{ fontWeight: 600, marginBottom: '0.5rem', display: 'block' }}>🎬 Chroma Key (Background Removal)</label>
                      <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
                          <input type="checkbox" checked={anim.chromaKeyEnabled || false} onChange={e => updateAnim({ chromaKeyEnabled: e.target.checked })} />
                          <span>Enable Chroma Key</span>
                        </label>
                        {anim.chromaKeyEnabled && (
                          <>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                              <label>Key Color:</label>
                              <input type="color" value={anim.chromaKeyColor || '#00ff00'} onChange={e => updateAnim({ chromaKeyColor: e.target.value })} />
                              <span className="scoring-admin__hint">{anim.chromaKeyColor || '#00ff00'}</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                              <label>Similarity:</label>
                              <input type="range" min={0.1} max={0.8} step={0.05} value={anim.chromaKeySimilarity || 0.4} onChange={e => updateAnim({ chromaKeySimilarity: Number(e.target.value) })} style={{ width: 100 }} />
                              <span className="scoring-admin__hint">{(anim.chromaKeySimilarity || 0.4).toFixed(2)}</span>
                            </div>
                          </>
                        )}
                      </div>
                      <p className="scoring-admin__hint" style={{ marginTop: '0.3rem' }}>
                        Upload a video with a solid color background (green screen). Enable chroma key and pick the background color to remove it.
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
            {/* Preview */}
            {anim.type === 'css' && (
              <div style={{ marginTop: '0.75rem', padding: '1rem', background: 'rgba(0,0,0,0.3)', borderRadius: 8, textAlign: 'center' }}>
                <span style={{ fontSize: `${24 * (anim.scale || 1)}px`, fontWeight: 900, color: anim.color || '#22c55e', textShadow: `0 0 20px ${anim.color || '#22c55e'}80` }}>
                  {anim.text || 'PREVIEW'}
                </span>
                <p className="scoring-admin__hint" style={{ marginTop: 4 }}>CSS default • {anim.durationMs}ms</p>
              </div>
            )}
            {isCustom && anim.mediaUrl && (
              <div style={{ marginTop: '0.75rem', padding: '1rem', background: 'rgba(0,0,0,0.3)', borderRadius: 8, textAlign: 'center' }}>
                {anim.type === 'video' ? (
                  <video src={anim.mediaUrl} autoPlay muted loop style={{ maxWidth: 200, maxHeight: 120, borderRadius: 8 }} />
                ) : anim.type === 'image' ? (
                  <img src={anim.mediaUrl} alt="preview" style={{ maxWidth: 200, maxHeight: 120, borderRadius: 8, objectFit: 'contain' }} />
                ) : null}
                <p className="scoring-admin__hint" style={{ marginTop: 4 }}>
                  Custom {anim.type} • {anim.durationMs}ms
                  {anim.chromaKeyEnabled && ` • Chroma: ${anim.chromaKeyColor || '#00ff00'}`}
                </p>
              </div>
            )}
          </div>
        );
      })}

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">Audience Comments</h3>
        <p className="scoring-admin__hint">Moderate audience and YouTube messages from the scorer or OBS dock before showing them on air.</p>
        <label className="scoring-admin__toggle-label">
          <input type="checkbox" checked={liveCommentSettings.enabled} onChange={event => setLiveCommentSettings(settings => ({ ...settings, enabled: event.target.checked }))} />
          Open audience comments
        </label>
        <label className="scoring-admin__toggle-label">
          <input type="checkbox" checked={liveCommentSettings.autoAdvance} onChange={event => setLiveCommentSettings(settings => ({ ...settings, autoAdvance: event.target.checked }))} />
          Automatically rotate through the queue
        </label>
        <div className="scoring-admin__field" style={{ maxWidth: 260, marginTop: '0.8rem' }}>
          <label>Time per on-air message (seconds)</label>
          <input type="number" min={3} max={60} value={liveCommentSettings.displayDurationSeconds} onChange={event => setLiveCommentSettings(settings => ({ ...settings, displayDurationSeconds: Number(event.target.value) }))} className="scoring-admin__input" />
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.7rem' }}>
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={() => void saveLiveCommentSettings()} disabled={savingLiveComments}>
            <IoSave size={16} /> {savingLiveComments ? 'Saving...' : 'Save comment settings'}
          </button>
        </div>
        <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', marginTop: '1rem', paddingTop: '1rem' }}>
          <label className="scoring-admin__toggle-label">
            <input type="checkbox" checked={liveCommentSettings.youtubeEnabled} onChange={event => setLiveCommentSettings(settings => ({ ...settings, youtubeEnabled: event.target.checked }))} />
            Enable YouTube Live Chat in OBS dock
          </label>
          <p className="scoring-admin__hint">Configure a Google OAuth web client with the YouTube read-only scope and this site as an authorized origin. The OBS dock user signs in; access tokens are not saved.</p>
          <div className="scoring-admin__form-grid" style={{ marginTop: '0.8rem' }}>
            <div className="scoring-admin__field">
              <label>Google OAuth client ID</label>
              <input type="text" value={liveCommentSettings.youtubeClientId || ''} onChange={event => setLiveCommentSettings(settings => ({ ...settings, youtubeClientId: event.target.value }))} className="scoring-admin__input" placeholder="...apps.googleusercontent.com" autoComplete="off" />
            </div>
            <div className="scoring-admin__field">
              <label>YouTube live video ID</label>
              <input type="text" value={liveCommentSettings.youtubeVideoId || ''} onChange={event => setLiveCommentSettings(settings => ({ ...settings, youtubeVideoId: event.target.value }))} className="scoring-admin__input" placeholder="Video ID from the live URL" />
            </div>
          </div>
          <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={() => void saveLiveCommentSettings()} disabled={savingLiveComments}>
            Save YouTube settings
          </button>
        </div>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">❓ Live Questions (Q key)</h3>
        <p className="scoring-admin__hint">Queue trivia questions to display during the broadcast. Press Q in the overlay to show the next question.</p>

        {/* Audience Answer Link */}
        <div className="scoring-admin__field" style={{ marginBottom: '1rem', padding: '0.75rem', background: 'rgba(251, 191, 36, 0.08)', border: '1px solid rgba(251, 191, 36, 0.2)', borderRadius: 8 }}>
          <label style={{ fontWeight: 600, marginBottom: '0.4rem', display: 'block' }}>📱 Audience Answer Link</label>
          <p className="scoring-admin__hint" style={{ marginBottom: '0.5rem' }}>Share this URL with the audience so they can vote on questions live. Append <code>?matchId=YOUR_MATCH_ID</code> for a specific match.</p>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <input type="text" readOnly value={`${window.location.origin}${window.location.pathname.replace('/cricket/scorer/admin', '/cricket/scorer/live-question')}`} className="scoring-admin__input" style={{ flex: 1, fontSize: '0.8rem' }} />
            <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={() => { navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname.replace('/cricket/scorer/admin', '/cricket/scorer/live-question')}`); onFeedback('Audience link copied!'); }}>
              Copy
            </button>
          </div>
        </div>

        <div className="scoring-admin__form-grid" style={{ marginBottom: '1rem' }}>
          <div className="scoring-admin__field">
            <label>Question</label>
            <input type="text" value={newQ.text} onChange={e => setNewQ(q => ({ ...q, text: e.target.value }))} placeholder="Who scored the most runs...?" className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Options (comma-separated)</label>
            <input type="text" value={newQ.options} onChange={e => setNewQ(q => ({ ...q, options: e.target.value }))} placeholder="Option A, Option B, Option C" className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Duration (seconds)</label>
            <input type="number" min={5} max={60} value={newQ.duration} onChange={e => setNewQ(q => ({ ...q, duration: Number(e.target.value) }))} className="scoring-admin__input" />
          </div>
        </div>
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={addQuestion}>
          <IoAdd size={16} /> Add Question
        </button>

        {liveQuestions.length > 0 && (
          <div className="scoring-admin__question-list">
            {liveQuestions.map((q, i) => (
              <div key={q.id} className="scoring-admin__question-card">
                <span className="scoring-admin__question-num">Q{i + 1}</span>
                <div className="scoring-admin__question-text">
                  <strong>{q.text}</strong>
                  {q.options && <span className="scoring-admin__question-options">{q.options.join(' · ')}</span>}
                </div>
                <span className="scoring-admin__question-duration">{q.duration}s</span>
                <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" onClick={() => removeQuestion(q.id)}>
                  <IoTrash size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">⌨️ OBS Overlay Keyboard Shortcuts</h3>
        <div className="scoring-admin__shortcuts-grid">
          {[
            { key: 'F', desc: 'Full Scorecard' },
            { key: '[', desc: 'Facing Batsman Stats' },
            { key: ']', desc: 'Non-Striker Stats' },
            { key: '; / \'', desc: 'Current Bowler Stats' },
            { key: '4', desc: 'Boundary Animation' },
            { key: '6', desc: 'Sixer Animation' },
            { key: 'W', desc: 'Wicket Alert' },
            { key: 'D', desc: 'Duck Out Overlay' },
            { key: 'H', desc: 'Hat-Trick Celebration' },
            { key: 'Q', desc: 'Live Question' },
            { key: 'ESC', desc: 'Dismiss All Overlays' },
          ].map(s => (
            <div key={s.key} className="scoring-admin__shortcut-item">
              <kbd className="scoring-admin__kbd">{s.key}</kbd>
              <span>{s.desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// PRE-MATCH TAB — Toss videos, squad reveal, impact players
// ═══════════════════════════════════════════════════════════════════════════════

function PreMatchTab({ matches, config, setConfig, onFeedback, soldPlayers }: {
  matches: MatchSetup[];
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  onFeedback: (msg: string) => void;
  soldPlayers: SoldPlayer[];
}) {
  const navigate = useNavigate();
  const [selectedMatchId, setSelectedMatchId] = useState<string>('');
  const [preMatchState, setPreMatchState] = useState<PreMatchState | null>(null);
  const [lineups, setLineups] = useState<{ teamA: MatchLineup | null; teamB: MatchLineup | null }>({ teamA: null, teamB: null });
  const [saving, setSaving] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [squadDesign, setSquadDesign] = useState<MatchSquadOverlayDesign>(DEFAULT_MATCH_SQUAD_OVERLAY_DESIGN);

  // Toss config state
  const [tossConfig, setTossConfig] = useState<TossConfig>({
    chromaKeyEnabled: true,
    chromaKeyColor: '#00FF00',
  });

  // Squad reveal config
  const [autoReveal, setAutoReveal] = useState(true);
  const [delayAfterToss, setDelayAfterToss] = useState(10);
  const [playerRevealInterval, setPlayerRevealInterval] = useState(DEFAULT_MATCH_SQUAD_OVERLAY_DESIGN.playerRevealIntervalMs);

  // Impact players
  const [impactPlayersA, setImpactPlayersA] = useState<ImpactPlayer[]>([]);
  const [impactPlayersB, setImpactPlayersB] = useState<ImpactPlayer[]>([]);

  const selectedMatch = matches.find(m => m.id === selectedMatchId);

  useEffect(() => {
    const db = realtimeSync.getDatabase();
    if (!db) return;
    return onValue(ref(db, tenantPath('scorecardDesigner/cricket/squadOverlayDesign')), snapshot => {
      const design = normalizeMatchSquadOverlayDesign(snapshot.val());
      setSquadDesign(design);
      setDelayAfterToss(design.delayAfterTossMs / 1000);
      setPlayerRevealInterval(design.playerRevealIntervalMs);
      setTossConfig(current => ({ ...current, tossDurationSeconds: design.tossAnimationDurationMs / 1000 }));
    });
  }, []);

  // Load pre-match state and lineups when match is selected
  useEffect(() => {
    if (!selectedMatchId) return;
    const unsubs: (() => void)[] = [];

    try {
      unsubs.push(scoringService.subscribePreMatchState(selectedMatchId, (state) => {
        setPreMatchState(state);
        if (state.squadRevealConfig) {
          setAutoReveal(state.squadRevealConfig.autoReveal);
        }
        if (state.impactPlayers) {
          setImpactPlayersA(state.impactPlayers.teamA || []);
          setImpactPlayersB(state.impactPlayers.teamB || []);
        }
      }));
    } catch { /* not initialized */ }

    // Load lineups
    const loadLineups = async () => {
      if (!selectedMatch) return;
      try {
        const [lineupA, lineupB] = await Promise.all([
          scoringService.getLineup(selectedMatchId, selectedMatch.teamA.id),
          scoringService.getLineup(selectedMatchId, selectedMatch.teamB.id),
        ]);
        setLineups({ teamA: lineupA, teamB: lineupB });
      } catch { /* ignore */ }
    };
    loadLineups();

    return () => unsubs.forEach(u => u());
  }, [selectedMatchId, selectedMatch]);

  // Load toss config from overlay config
  useEffect(() => {
    if (config.tossConfig) {
      setTossConfig(config.tossConfig);
    }
  }, [config.tossConfig]);

  const handleSaveTossConfig = async () => {
    setSaving(true);
    try {
      const updatedDesign = normalizeMatchSquadOverlayDesign({
        ...squadDesign,
        tossAnimationDurationMs: (tossConfig.tossDurationSeconds || 5) * 1000,
      });
      await scoringService.saveOverlayConfig({ ...config, tossConfig });
      const db = realtimeSync.getDatabase();
      if (db) await fbSet(ref(db, tenantPath('scorecardDesigner/cricket/squadOverlayDesign')), updatedDesign);
      setConfig({ ...config, tossConfig });
      setSquadDesign(updatedDesign);
      onFeedback('Toss video config saved');
    } catch { onFeedback('Failed to save toss config'); }
    finally { setSaving(false); }
  };

  const handleUploadVideo = async (file: File, field: 'headsVideoUrl' | 'tailsVideoUrl') => {
    try {
      const url = await uploadFileToStorage(file, `media/scoring/toss/${field}-${Date.now()}`);
      setTossConfig(prev => ({ ...prev, [field]: url }));
      onFeedback(`${field === 'headsVideoUrl' ? 'Heads' : 'Tails'} video uploaded`);
    } catch { onFeedback('Upload failed'); }
  };

  const handleSavePreMatch = async () => {
    if (!selectedMatchId || !selectedMatch) { onFeedback('Select a match first'); return; }
    setSaving(true);
    try {
      const state: PreMatchState = {
        matchId: selectedMatchId,
        phase: preMatchState?.phase || 'idle',
        tossResult: preMatchState?.tossResult,
        squadRevealConfig: {
          autoReveal,
          delayAfterTossSeconds: delayAfterToss,
          playerRevealIntervalMs: playerRevealInterval,
        },
        impactPlayers: {
          teamA: impactPlayersA.slice(0, 4),
          teamB: impactPlayersB.slice(0, 4),
        },
        revealedPlayersTeamA: preMatchState?.revealedPlayersTeamA || [],
        revealedPlayersTeamB: preMatchState?.revealedPlayersTeamB || [],
        lastUpdated: Date.now(),
      };
      await scoringService.savePreMatchState(selectedMatchId, state);
      const db = realtimeSync.getDatabase();
      if (db) {
        const updatedDesign = normalizeMatchSquadOverlayDesign({
          ...squadDesign,
          delayAfterTossMs: delayAfterToss * 1000,
          playerRevealIntervalMs: playerRevealInterval,
        });
        await fbSet(ref(db, tenantPath('scorecardDesigner/cricket/squadOverlayDesign')), updatedDesign);
        setSquadDesign(updatedDesign);
      }
      onFeedback('Pre-match config saved');
    } catch { onFeedback('Failed to save pre-match config'); }
    finally { setSaving(false); }
  };

  const handleTriggerPhase = async (phase: PreMatchState['phase']) => {
    if (!selectedMatchId) { onFeedback('Select a match first'); return; }
    try {
      cancelPreMatchSequence(selectedMatchId);
      await scoringService.updatePreMatchPhase(selectedMatchId, phase);
      onFeedback(`Phase: ${phase}`);
    } catch { onFeedback('Failed to update phase'); }
  };

  const handleSetTossResult = async (wonBy: string, elected: 'bat' | 'bowl', coinSide: 'heads' | 'tails') => {
    if (!selectedMatchId) return;
    try {
      cancelPreMatchSequence(selectedMatchId);
      const base: PreMatchState = preMatchState || {
        matchId: selectedMatchId,
        phase: 'idle' as const,
        squadRevealConfig: { autoReveal: true, delayAfterTossSeconds: 10, playerRevealIntervalMs: 2000 },
        impactPlayers: { teamA: [], teamB: [] },
        revealedPlayersTeamA: [],
        revealedPlayersTeamB: [],
        lastUpdated: Date.now(),
      };
      await scoringService.savePreMatchState(selectedMatchId, {
        ...base,
        tossResult: { wonBy, elected, coinSide },
        phase: 'toss_animation',
        lastUpdated: Date.now(),
      });
      // Also update the match setup
      await scoringService.updateMatch(selectedMatchId, { tossWonBy: wonBy, tossElected: elected });
      onFeedback('Toss result set');
    } catch { onFeedback('Failed to save toss result'); }
  };

  const addImpactPlayer = (team: 'A' | 'B', player: ImpactPlayer) => {
    if (team === 'A') {
      if (impactPlayersA.length >= 4) { onFeedback('Maximum 4 impact players per team'); return; }
      setImpactPlayersA(prev => [...prev, player]);
    } else {
      if (impactPlayersB.length >= 4) { onFeedback('Maximum 4 impact players per team'); return; }
      setImpactPlayersB(prev => [...prev, player]);
    }
  };

  const removeImpactPlayer = (team: 'A' | 'B', playerId: string) => {
    if (team === 'A') setImpactPlayersA(prev => prev.filter(p => p.playerId !== playerId));
    else setImpactPlayersB(prev => prev.filter(p => p.playerId !== playerId));
  };

  return (
    <div className="scoring-admin__section">
      <div className="scoring-admin__section-header">
        <h2>Pre-Match Setup</h2>
        <div className="scoring-admin__prematch-actions">
          <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={() => setShowPreview(true)}>
            <IoPlay size={16} /> Preview Overlay
          </button>
          <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={() => navigate('/cricket/scorer/designer?mode=squad')}>
            <IoPencil size={16} /> Edit Design
          </button>
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSavePreMatch} disabled={saving}>
            <IoSave size={16} /> Save All
          </button>
        </div>
      </div>

      {showPreview && (
        <PreMatchPreviewModal
          match={selectedMatch || null}
          lineups={lineups}
          state={preMatchState}
          config={{ ...config, tossConfig }}
          squadDesign={{ ...squadDesign, tossAnimationDurationMs: (tossConfig.tossDurationSeconds || 5) * 1000, delayAfterTossMs: delayAfterToss * 1000, playerRevealIntervalMs: playerRevealInterval }}
          autoReveal={autoReveal}
          delayAfterToss={delayAfterToss}
          playerRevealInterval={playerRevealInterval}
          impactPlayersA={impactPlayersA}
          impactPlayersB={impactPlayersB}
          onClose={() => setShowPreview(false)}
          onEdit={() => { setShowPreview(false); navigate('/cricket/scorer/designer?mode=squad'); }}
        />
      )}

      {/* Match Selector */}
      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">🏏 Select Match</h3>
        <div className="scoring-admin__field" style={{ maxWidth: 500 }}>
          <select value={selectedMatchId} onChange={e => setSelectedMatchId(e.target.value)} className="scoring-admin__select">
            <option value="">Select a match...</option>
            {matches.map(m => (
              <option key={m.id} value={m.id}>{m.teamA.name} vs {m.teamB.name} — {new Date(m.date).toLocaleDateString()}</option>
            ))}
          </select>
        </div>
        {preMatchState && (
          <div style={{ marginTop: '0.75rem' }}>
            <span className="scoring-admin__hint">Current phase: <strong>{preMatchState.phase}</strong></span>
          </div>
        )}
      </div>

      {/* Phase Controls */}
      {selectedMatchId && (
        <div className="scoring-admin__form-card">
          <h3 className="scoring-admin__subsection-title">🎬 Overlay Phase Controls</h3>
          <p className="scoring-admin__hint">Trigger each phase manually for the OBS overlay. Phases play in sequence on the broadcast.</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.75rem' }}>
            {([
              { phase: 'squad_display' as const, label: 'Show Squads', color: '#3b82f6' },
              { phase: 'toss_animation' as const, label: 'Toss Animation', color: '#f59e0b' },
              { phase: 'toss_result' as const, label: 'Toss Result', color: '#10b981' },
              { phase: 'squad_reveal_teamA' as const, label: 'Reveal Team A', color: '#8b5cf6' },
              { phase: 'squad_reveal_teamB' as const, label: 'Reveal Team B', color: '#ec4899' },
              { phase: 'impact_players' as const, label: 'Impact Players', color: '#ef4444' },
              { phase: 'match_ready' as const, label: 'Match Ready', color: '#22c55e' },
              { phase: 'idle' as const, label: 'Reset (Idle)', color: '#6b7280' },
            ]).map(item => (
              <button
                key={item.phase}
                className="scoring-admin__btn scoring-admin__btn--sm"
                style={{ background: preMatchState?.phase === item.phase ? item.color : undefined, color: preMatchState?.phase === item.phase ? '#fff' : undefined }}
                onClick={() => handleTriggerPhase(item.phase)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Toss Video Config */}
      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">🪙 Toss Animation Videos</h3>
        <p className="scoring-admin__hint">Upload coin flip videos. A chroma green matte filter will be applied in the overlay for transparent background.</p>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label>Heads Video</label>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="text" value={tossConfig.headsVideoUrl || ''} onChange={e => setTossConfig(prev => ({ ...prev, headsVideoUrl: e.target.value }))} placeholder="Video URL" className="scoring-admin__input" style={{ flex: 1 }} />
              <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                Upload
                <input type="file" accept="video/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUploadVideo(e.target.files[0], 'headsVideoUrl'); }} />
              </label>
            </div>
          </div>
          <div className="scoring-admin__field">
            <label>Tails Video</label>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="text" value={tossConfig.tailsVideoUrl || ''} onChange={e => setTossConfig(prev => ({ ...prev, tailsVideoUrl: e.target.value }))} placeholder="Video URL" className="scoring-admin__input" style={{ flex: 1 }} />
              <label className="scoring-admin__btn scoring-admin__btn--secondary" style={{ cursor: 'pointer' }}>
                Upload
                <input type="file" accept="video/*" style={{ display: 'none' }} onChange={e => { if (e.target.files?.[0]) handleUploadVideo(e.target.files[0], 'tailsVideoUrl'); }} />
              </label>
            </div>
          </div>
          <div className="scoring-admin__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input type="checkbox" checked={tossConfig.chromaKeyEnabled} onChange={e => setTossConfig(prev => ({ ...prev, chromaKeyEnabled: e.target.checked }))} />
              Enable Chroma Key (Green Screen)
            </label>
          </div>
          <div className="scoring-admin__field">
            <label>Chroma Key Color</label>
            <input type="color" value={tossConfig.chromaKeyColor} onChange={e => setTossConfig(prev => ({ ...prev, chromaKeyColor: e.target.value }))} />
          </div>
          <div className="scoring-admin__field">
            <label>Chroma Key Sensitivity (0.1 - 1.0)</label>
            <input type="number" min="0.1" max="1" step="0.05" value={tossConfig.chromaKeySimilarity || 0.4} onChange={e => setTossConfig(prev => ({ ...prev, chromaKeySimilarity: parseFloat(e.target.value) || 0.4 }))} className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Toss Display Duration (seconds)</label>
            <input type="number" min="3" max="30" step="1" value={tossConfig.tossDurationSeconds || 5} onChange={e => setTossConfig(prev => ({ ...prev, tossDurationSeconds: parseInt(e.target.value) || 5 }))} className="scoring-admin__input" />
          </div>
        </div>
        <div className="scoring-admin__form-actions">
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSaveTossConfig} disabled={saving}>
            <IoSave size={16} /> Save Toss Config
          </button>
        </div>
      </div>

      {/* Toss Result */}
      {selectedMatch && (
        <div className="scoring-admin__form-card">
          <h3 className="scoring-admin__subsection-title">🏆 Set Toss Result</h3>
          {preMatchState?.tossResult ? (
            <div className="scoring-admin__hint" style={{ marginBottom: '0.75rem' }}>
              Toss won by: <strong>{preMatchState.tossResult.wonBy === selectedMatch.teamA.id ? selectedMatch.teamA.name : selectedMatch.teamB.name}</strong> —
              Elected to <strong>{preMatchState.tossResult.elected}</strong> —
              Coin: <strong>{preMatchState.tossResult.coinSide}</strong>
            </div>
          ) : (
            <p className="scoring-admin__hint">Select who won the toss and their choice.</p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {[selectedMatch.teamA, selectedMatch.teamB].map(team => (
              ['bat' as const, 'bowl' as const].map(choice => (
                ['heads' as const, 'tails' as const].map(coin => (
                  <button
                    key={`${team.id}-${choice}-${coin}`}
                    className="scoring-admin__btn scoring-admin__btn--sm"
                    style={{ fontSize: '0.75rem' }}
                    onClick={() => handleSetTossResult(team.id, choice, coin)}
                  >
                    {team.name} — {choice} ({coin})
                  </button>
                ))
              ))
            ))}
          </div>
        </div>
      )}

      {/* Squad Reveal Config */}
      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">👥 Squad Reveal Config</h3>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input type="checkbox" checked={autoReveal} onChange={e => setAutoReveal(e.target.checked)} />
              Auto-reveal squad after toss
            </label>
          </div>
          <div className="scoring-admin__field">
            <label>Delay after toss (seconds)</label>
            <input type="number" min={1} max={120} value={delayAfterToss} onChange={e => setDelayAfterToss(Number(e.target.value))} className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Player reveal interval (ms)</label>
            <input type="number" min={100} max={2000} step={50} value={playerRevealInterval} onChange={e => setPlayerRevealInterval(Number(e.target.value))} className="scoring-admin__input" />
          </div>
          <div className="scoring-admin__field">
            <label>Hold full lineup after reveal (seconds)</label>
            <input type="number" min={0} max={60} step={0.5} value={squadDesign.squadRevealHoldDurationMs / 1000} onChange={e => setSquadDesign(current => ({ ...current, squadRevealHoldDurationMs: Math.round(Number(e.target.value) * 1000) }))} className="scoring-admin__input" />
          </div>
        </div>
      </div>

      {/* Impact Players */}
      {selectedMatch && (
        <div className="scoring-admin__form-card">
          <h3 className="scoring-admin__subsection-title">⚡ Impact Substitutes (from remaining squad)</h3>
          <p className="scoring-admin__hint">Select up to 4 impact substitutes per team from players NOT in the playing XI. These will be shown in squad reveal and match view.</p>

          {/* Team A Impact Players */}
          <div style={{ marginTop: '1rem' }}>
            <h4 style={{ color: selectedMatch.teamA.primaryColor || '#3b82f6', margin: '0 0 0.5rem' }}>{selectedMatch.teamA.name} — Impact Subs</h4>
            <div className="scoring-admin__impact-list">
              {impactPlayersA.map(p => (
                <div key={p.playerId} className="scoring-admin__impact-item">
                  <span>{p.playerName} ({p.role})</span>
                  <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" onClick={() => removeImpactPlayer('A', p.playerId)}>
                    <IoTrash size={14} />
                  </button>
                </div>
              ))}
              {impactPlayersA.length < 4 && (() => {
                const playingXIIds = new Set((lineups.teamA?.players || []).map(p => p.playerId));
                const remainingSquad = soldPlayers
                  .filter(player => belongsToTeam(player, selectedMatch.teamA) && !playingXIIds.has(player.id))
                  .filter(p => !impactPlayersA.some(ip => ip.playerId === p.id));
                return remainingSquad.length > 0 ? (
                  <select
                    className="scoring-admin__select"
                    onChange={e => {
                      const player = remainingSquad.find(p => p.id === e.target.value);
                      if (player) {
                        addImpactPlayer('A', { playerId: player.id, playerName: player.name, role: player.role || 'Unknown', imageUrl: player.imageUrl });
                        e.target.value = '';
                      }
                    }}
                    defaultValue=""
                  >
                    <option value="">+ Add impact sub from remaining squad...</option>
                    {remainingSquad.map(p => <option key={p.id} value={p.id}>{p.name} ({p.role || 'Unknown'})</option>)}
                  </select>
                ) : (
                  <span className="scoring-admin__hint">
                    {lineups.teamA ? 'No remaining players in squad (all in playing XI)' : 'Save lineup first to see remaining squad'}
                  </span>
                );
              })()}
            </div>
          </div>

          {/* Team B Impact Players */}
          <div style={{ marginTop: '1rem' }}>
            <h4 style={{ color: selectedMatch.teamB.primaryColor || '#ef4444', margin: '0 0 0.5rem' }}>{selectedMatch.teamB.name} — Impact Subs</h4>
            <div className="scoring-admin__impact-list">
              {impactPlayersB.map(p => (
                <div key={p.playerId} className="scoring-admin__impact-item">
                  <span>{p.playerName} ({p.role})</span>
                  <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" onClick={() => removeImpactPlayer('B', p.playerId)}>
                    <IoTrash size={14} />
                  </button>
                </div>
              ))}
              {impactPlayersB.length < 4 && (() => {
                const playingXIIds = new Set((lineups.teamB?.players || []).map(p => p.playerId));
                const remainingSquad = soldPlayers
                  .filter(player => belongsToTeam(player, selectedMatch.teamB) && !playingXIIds.has(player.id))
                  .filter(p => !impactPlayersB.some(ip => ip.playerId === p.id));
                return remainingSquad.length > 0 ? (
                  <select
                    className="scoring-admin__select"
                    onChange={e => {
                      const player = remainingSquad.find(p => p.id === e.target.value);
                      if (player) {
                        addImpactPlayer('B', { playerId: player.id, playerName: player.name, role: player.role || 'Unknown', imageUrl: player.imageUrl });
                        e.target.value = '';
                      }
                    }}
                    defaultValue=""
                  >
                    <option value="">+ Add impact sub from remaining squad...</option>
                    {remainingSquad.map(p => <option key={p.id} value={p.id}>{p.name} ({p.role || 'Unknown'})</option>)}
                  </select>
                ) : (
                  <span className="scoring-admin__hint">
                    {lineups.teamB ? 'No remaining players in squad (all in playing XI)' : 'Save lineup first to see remaining squad'}
                  </span>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Pre-Match Sequence Info */}
      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">📋 Broadcast Sequence</h3>
        <div className="scoring-admin__shortcuts-grid">
          {[
            { step: '1', desc: 'Squad Display — Show both teams\' full squads' },
            { step: '2', desc: 'Toss Animation — Coin flip video with chroma key' },
            { step: '3', desc: 'Toss Result — Winner & batting/bowling choice' },
            { step: '4', desc: 'Squad Reveal (Team A) — Animated player-by-player' },
            { step: '5', desc: 'Squad Reveal (Team B) — Animated player-by-player' },
            { step: '6', desc: 'Impact Players — 4 per team on right side' },
            { step: '7', desc: 'Match Ready — Transition to live scoring' },
          ].map(s => (
            <div key={s.step} className="scoring-admin__shortcut-item">
              <kbd className="scoring-admin__kbd">{s.step}</kbd>
              <span>{s.desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// SQUAD SELECTION MODAL — Pick Playing XI from auctioned players
// ═══════════════════════════════════════════════════════════════════════════════

function SquadSelectionModal({ match, soldPlayers, onSave, onClose }: {
  match: MatchSetup;
  soldPlayers: SoldPlayer[];
  onSave: (matchId: string, lineupA: MatchLineup, lineupB: MatchLineup, impactA: ImpactPlayer[], impactB: ImpactPlayer[]) => void;
  onClose: () => void;
}) {
  const [activeTeam, setActiveTeam] = useState<'A' | 'B'>('A');
  const [selectedA, setSelectedA] = useState<string[]>([]);
  const [selectedB, setSelectedB] = useState<string[]>([]);
  const [captainA, setCaptainA] = useState('');
  const [captainB, setCaptainB] = useState('');
  const [wkA, setWkA] = useState('');
  const [wkB, setWkB] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadedExisting, setLoadedExisting] = useState(false);

  const teamAPlayers = soldPlayers.filter(player => belongsToTeam(player, match.teamA));
  const teamBPlayers = soldPlayers.filter(player => belongsToTeam(player, match.teamB));

  // Load existing lineups, or pre-select default playing 11
  useEffect(() => {
    if (loadedExisting) return;
    const loadLineups = async () => {
      try {
        const [la, lb] = await Promise.all([
          scoringService.getLineup(match.id, match.teamA.id),
          scoringService.getLineup(match.id, match.teamB.id),
        ]);
        if (la && la.players.length > 0) {
          setSelectedA(la.players.map(p => p.playerId));
          const cap = la.players.find(p => p.isCaptain);
          const wk = la.players.find(p => p.isWicketKeeper);
          if (cap) setCaptainA(cap.playerId);
          if (wk) setWkA(wk.playerId);
        } else {
          // Auto-select first 11 players as default playing XI
          setSelectedA(teamAPlayers.slice(0, 11).map(p => p.id));
        }
        if (lb && lb.players.length > 0) {
          setSelectedB(lb.players.map(p => p.playerId));
          const cap = lb.players.find(p => p.isCaptain);
          const wk = lb.players.find(p => p.isWicketKeeper);
          if (cap) setCaptainB(cap.playerId);
          if (wk) setWkB(wk.playerId);
        } else {
          // Auto-select first 11 players as default playing XI
          setSelectedB(teamBPlayers.slice(0, 11).map(p => p.id));
        }
      } catch {
        // No existing lineups — pre-select defaults
        setSelectedA(teamAPlayers.slice(0, 11).map(p => p.id));
        setSelectedB(teamBPlayers.slice(0, 11).map(p => p.id));
      }
      setLoadedExisting(true);
    };
    loadLineups();
  }, [match.id, match.teamA.id, match.teamB.id, loadedExisting]);

  const togglePlayer = (playerId: string, team: 'A' | 'B') => {
    const setter = team === 'A' ? setSelectedA : setSelectedB;
    const selected = team === 'A' ? selectedA : selectedB;
    if (selected.includes(playerId)) {
      setter(selected.filter(id => id !== playerId));
      if (team === 'A' && captainA === playerId) setCaptainA('');
      if (team === 'A' && wkA === playerId) setWkA('');
      if (team === 'B' && captainB === playerId) setCaptainB('');
      if (team === 'B' && wkB === playerId) setWkB('');
    } else {
      setter([...selected, playerId]);
    }
  };

  const selectAll = (team: 'A' | 'B') => {
    const players = team === 'A' ? teamAPlayers : teamBPlayers;
    const setter = team === 'A' ? setSelectedA : setSelectedB;
    setter(players.map(p => p.id));
  };

  const buildLineup = (teamId: string, players: SoldPlayer[], selected: string[], captain: string, wk: string): MatchLineup => ({
    matchId: match.id,
    teamId,
    players: selected.map((id, idx) => {
      const p = players.find(pl => pl.id === id);
      return {
        playerId: id,
        playerName: p?.name || 'Unknown',
        role: p?.role || 'Uncategorized',
        battingOrder: idx + 1,
        isCaptain: id === captain,
        isWicketKeeper: id === wk,
        isImpactSub: idx >= 11,
      };
    }),
  });

  const buildImpactPlayers = (players: SoldPlayer[], selected: string[]): ImpactPlayer[] => (
    selected.slice(11, 15).map((id) => {
      const p = players.find(pl => pl.id === id);
      return {
        playerId: id,
        playerName: p?.name || 'Unknown',
        role: p?.role || 'Uncategorized',
        imageUrl: p?.imageUrl,
      };
    })
  );

  const handleSave = async () => {
    if (selectedA.length === 0 && selectedB.length === 0) return;
    setSaving(true);
    const lineupA = buildLineup(match.teamA.id, teamAPlayers, selectedA, captainA, wkA);
    const lineupB = buildLineup(match.teamB.id, teamBPlayers, selectedB, captainB, wkB);
    const impactA = buildImpactPlayers(teamAPlayers, selectedA);
    const impactB = buildImpactPlayers(teamBPlayers, selectedB);
    await onSave(match.id, lineupA, lineupB, impactA, impactB);
    setSaving(false);
  };

  useEffect(() => {
    if (captainA && selectedA.indexOf(captainA) >= 11) setCaptainA('');
    if (wkA && selectedA.indexOf(wkA) >= 11) setWkA('');
  }, [selectedA, captainA, wkA]);

  useEffect(() => {
    if (captainB && selectedB.indexOf(captainB) >= 11) setCaptainB('');
    if (wkB && selectedB.indexOf(wkB) >= 11) setWkB('');
  }, [selectedB, captainB, wkB]);

  const renderTeamSquad = (team: 'A' | 'B') => {
    const teamInfo = team === 'A' ? match.teamA : match.teamB;
    const players = team === 'A' ? teamAPlayers : teamBPlayers;
    const selected = team === 'A' ? selectedA : selectedB;
    const captain = team === 'A' ? captainA : captainB;
    const wk = team === 'A' ? wkA : wkB;
    const setCaptain = team === 'A' ? setCaptainA : setCaptainB;
    const setWk = team === 'A' ? setWkA : setWkB;

    return (
      <div className="squad-modal__team">
        <div className="squad-modal__team-header" style={{ borderColor: teamInfo.primaryColor || '#3b82f6' }}>
          {teamInfo.logoUrl && <img src={teamInfo.logoUrl} alt="" className="squad-modal__team-logo" />}
          <div>
            <h3 className="squad-modal__team-name" style={{ color: teamInfo.primaryColor || '#3b82f6' }}>{teamInfo.name}</h3>
            <span className="squad-modal__count">
              XI: {Math.min(selected.length, 11)}/11 · Impact: {Math.max(0, selected.length - 11)} · {players.length} available
            </span>
          </div>
          {players.length >= 11 && selected.length === 0 && (
            <button className="scoring-admin__btn scoring-admin__btn--sm" onClick={() => selectAll(team)}>Select All Squad</button>
          )}
        </div>

        <div className="squad-modal__players">
          {players.map(p => {
            const isSelected = selected.includes(p.id);
            const isCap = captain === p.id;
            const isWk = wk === p.id;
            const selectedIndex = selected.indexOf(p.id);
            const isImpactCandidate = isSelected && selectedIndex >= 11;
            return (
              <div
                key={p.id}
                className={`squad-modal__player ${isSelected ? 'squad-modal__player--selected' : ''}`}
                onClick={() => togglePlayer(p.id, team)}
              >
                <div className="squad-modal__player-check">
                  {isSelected ? String(selectedIndex + 1) : ''}
                </div>
                <div className="squad-modal__player-info">
                  <span className="squad-modal__player-name">{p.name}</span>
                  <span className="squad-modal__player-role">{p.role}</span>
                </div>
                <div className="squad-modal__player-badges">
                  {isCap && <span className="squad-modal__badge squad-modal__badge--cap">C</span>}
                  {isWk && <span className="squad-modal__badge squad-modal__badge--wk">WK</span>}
                  {isImpactCandidate && <span className="squad-modal__badge">IMPACT</span>}
                </div>
                {isSelected && !isImpactCandidate && (
                  <div className="squad-modal__player-actions" onClick={e => e.stopPropagation()}>
                    <button
                      className={`squad-modal__role-btn ${isCap ? 'active' : ''}`}
                      onClick={() => setCaptain(isCap ? '' : p.id)}
                      title="Captain"
                    >C</button>
                    <button
                      className={`squad-modal__role-btn ${isWk ? 'active' : ''}`}
                      onClick={() => setWk(isWk ? '' : p.id)}
                      title="Wicket Keeper"
                    >WK</button>
                  </div>
                )}
              </div>
            );
          })}
          {players.length === 0 && (
            <div className="squad-modal__empty">No sold players found for this team. Complete the auction first.</div>
          )}
        </div>
      </div>
    );
  };

  return (
    <motion.div className="squad-modal__overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div className="squad-modal" initial={{ scale: 0.9, y: 30 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.9, y: 30 }} onClick={e => e.stopPropagation()}>
        <div className="squad-modal__header">
          <div>
            <h2 className="squad-modal__title">Select Playing XI + Impact Subs</h2>
            <p className="squad-modal__subtitle">{match.teamA.name} vs {match.teamB.name} · {match.venue}</p>
          </div>
          <button className="scoring-admin__close-btn" onClick={onClose}><IoClose size={20} /></button>
        </div>

        <div className="squad-modal__team-tabs">
          <button className={`squad-modal__team-tab ${activeTeam === 'A' ? 'active' : ''}`} style={{ '--tab-color': match.teamA.primaryColor || '#3b82f6' } as React.CSSProperties} onClick={() => setActiveTeam('A')}>
            {match.teamA.name} ({selectedA.length})
          </button>
          <button className={`squad-modal__team-tab ${activeTeam === 'B' ? 'active' : ''}`} style={{ '--tab-color': match.teamB.primaryColor || '#ef4444' } as React.CSSProperties} onClick={() => setActiveTeam('B')}>
            {match.teamB.name} ({selectedB.length})
          </button>
        </div>

        <div className="squad-modal__body">
          <div className="squad-modal__desktop-grid">
            {renderTeamSquad('A')}
            <div className="squad-modal__divider" />
            {renderTeamSquad('B')}
          </div>
          <div className="squad-modal__mobile-view">
            {renderTeamSquad(activeTeam)}
          </div>
        </div>

        <div className="squad-modal__footer">
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave} disabled={saving}>
            <IoSave size={16} /> {saving ? 'Saving...' : 'Save Squad'}
          </button>
          <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={onClose}>Cancel</button>
        </div>
      </motion.div>
    </motion.div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// TICKER CONFIG TAB
// ═══════════════════════════════════════════════════════════════════════════════

function TickerTab({ config, setConfig, onFeedback }: {
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  onFeedback: (msg: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const ticker = config.tickerConfig || {
    mode: 'html' as const,
    position: 'bottom' as const,
    height: 120,
    showBowlerOnRight: true,
    animationSpeed: 500,
    widgetModes: ['run_rate'] as TickerStatWidget[],
    projectionRpos: [9, 12, 14],
  };

  const activeWidgetModes = ticker.widgetsEnabled === false ? [] : ticker.widgetModes
    || (ticker.infoMode === 'target' ? ['chase'] : ticker.infoMode === 'projection' ? ['projection'] : ['run_rate']);

  const projectionRatesText = (ticker.projectionRpos && ticker.projectionRpos.length > 0
    ? ticker.projectionRpos
    : [9, 12, 14]).join(', ');

  const updateTicker = (updates: Partial<TickerConfig>) => {
    const updated = { ...ticker, ...updates };
    setConfig({ ...config, tickerConfig: updated });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await scoringService.saveOverlayConfig(config);
      onFeedback('Ticker config saved');
    } catch (err) {
      onFeedback(`Save failed: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="scoring-admin__section">
      <h2 className="scoring-admin__section-title"><IoDesktop size={20} /> Scorecard Ticker</h2>
      <p className="scoring-admin__section-desc">Configure the bottom-of-screen ticker bar for OBS broadcast</p>

      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field">
          <label>Design</label>
          <select
            className="scoring-admin__select"
            value={ticker.design || 'glass'}
            onChange={e => updateTicker({ design: e.target.value as 'glass' | 'premium' })}
          >
            <option value="glass">Glass (Light frosted panels)</option>
            <option value="premium">Premium Gold (Dark purple &amp; gold)</option>
          </select>
        </div>

        <div className="scoring-admin__field">
          <label>Mode</label>
          <select
            className="scoring-admin__select"
            value={ticker.mode}
            onChange={e => updateTicker({ mode: e.target.value as 'html' | 'png' })}
          >
            <option value="html">HTML/CSS (animated)</option>
            <option value="png">PNG Template (static)</option>
          </select>
        </div>

        <div className="scoring-admin__field">
          <label>Position</label>
          <select
            className="scoring-admin__select"
            value={ticker.position}
            onChange={e => updateTicker({ position: e.target.value as 'top' | 'bottom' })}
          >
            <option value="bottom">Bottom</option>
            <option value="top">Top</option>
          </select>
        </div>

        <div className="scoring-admin__field">
          <label>Height (px)</label>
          <input
            type="number"
            className="scoring-admin__input"
            value={ticker.height}
            onChange={e => updateTicker({ height: Number(e.target.value) })}
          />
        </div>

        <div className="scoring-admin__field">
          <label>Animation Speed (ms)</label>
          <input
            type="number"
            className="scoring-admin__input"
            value={ticker.animationSpeed}
            onChange={e => updateTicker({ animationSpeed: Number(e.target.value) })}
          />
        </div>

        <div className="scoring-admin__field scoring-admin__field--checkbox">
          <label>
            <input
              type="checkbox"
              checked={ticker.showBowlerOnRight !== false}
              onChange={e => updateTicker({ showBowlerOnRight: e.target.checked })}
            />
            Show bowler stats on right side
          </label>
        </div>

        <div className="scoring-admin__field">
          <label>Dot Ball Symbol</label>
          <select
            className="scoring-admin__select"
            value={ticker.dotBallSymbol || '0'}
            onChange={e => updateTicker({ dotBallSymbol: e.target.value })}
          >
            <option value="0">0 (default)</option>
            <option value="•">• (dot)</option>
            <option value="🌳">🌳 (tree)</option>
            <option value="🌲">🌲 (evergreen)</option>
            <option value="🍃">🍃 (leaf)</option>
            <option value="❌">❌ (cross)</option>
            <option value="⚫">⚫ (black circle)</option>
            <option value="🔴">🔴 (red circle)</option>
          </select>
          <p className="scoring-admin__help">Symbol shown for dot balls in the over tracker</p>
        </div>

        <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
          <label><input type="checkbox" checked={ticker.widgetsEnabled !== false} onChange={event => updateTicker({ widgetsEnabled: event.target.checked })} /> Score Row Widgets</label>
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
            {([
              { key: 'run_rate', label: 'Run Rate (CRR / RRR)' },
              { key: 'projection', label: 'Projected Scores' },
              { key: 'chase', label: 'Runs/Balls to Win (2nd inns)' },
            ] as Array<{ key: TickerStatWidget; label: string }>).map(widget => (
              <label key={widget.key} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <input
                  type="checkbox"
                  checked={activeWidgetModes.includes(widget.key)}
                  onChange={e => {
                    const nextSet = new Set(activeWidgetModes);
                    if (e.target.checked) nextSet.add(widget.key);
                    else nextSet.delete(widget.key);
                    const next = Array.from(nextSet) as TickerStatWidget[];
                    updateTicker({ widgetModes: next, widgetsEnabled: true });
                  }}
                />
                {widget.label}
              </label>
            ))}
          </div>
          <p className="scoring-admin__help">Enabled widgets are rendered dynamically with adaptive spacing in premium ticker mode.</p>
        </div>

        <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
          <label>Projection RPO Options (comma-separated)</label>
          <input
            type="text"
            className="scoring-admin__input"
            value={projectionRatesText}
            onChange={e => {
              const parsed = e.target.value
                .split(',')
                .map(v => Number(v.trim()))
                .filter(v => Number.isFinite(v) && v > 0)
                .slice(0, 6);
              updateTicker({ projectionRpos: parsed.length > 0 ? parsed : [9, 12, 14] });
            }}
            placeholder="9, 12, 14"
          />
          <p className="scoring-admin__help">Used for alternate projection lines (for example 9/12/14 RPO).</p>
        </div>
      </div>

      {ticker.mode === 'html' && (
        <div className="scoring-admin__field scoring-admin__field--full">
          <label>Custom CSS (optional)</label>
          <textarea
            className="scoring-admin__textarea"
            rows={6}
            value={ticker.customCSS || ''}
            onChange={e => updateTicker({ customCSS: e.target.value })}
            placeholder={`.ticker { background: linear-gradient(to right, #1a1a2e, #16213e); }\n.ticker__score { font-size: 28px; }`}
          />
        </div>
      )}

      {ticker.mode === 'png' && (
        <div className="scoring-admin__field scoring-admin__field--full">
          <label>PNG Template URL</label>
          <input
            type="text"
            className="scoring-admin__input"
            value={ticker.pngTemplateUrl || ''}
            onChange={e => updateTicker({ pngTemplateUrl: e.target.value })}
            placeholder="https://storage.googleapis.com/..."
          />
          <p className="scoring-admin__help">Upload a PNG template with transparent areas where score data will be overlaid</p>
        </div>
      )}

      <div className="scoring-admin__actions">
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave} disabled={saving}>
          <IoSave size={16} /> {saving ? 'Saving...' : 'Save Ticker Config'}
        </button>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// STATS & MVP TAB
// ═══════════════════════════════════════════════════════════════════════════════

function StatsTab({ config, setConfig, onFeedback }: {
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  onFeedback: (msg: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const weights: MVPWeights = config.mvpWeights || DEFAULT_MVP_WEIGHTS;

  const updateWeights = (updates: Partial<MVPWeights>) => {
    const updated = { ...weights, ...updates };
    setConfig({ ...config, mvpWeights: updated });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await scoringService.saveOverlayConfig(config);
      onFeedback('Stats config saved');
    } catch (err) {
      onFeedback(`Save failed: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="scoring-admin__section">
      <h2 className="scoring-admin__section-title"><IoTrophy size={20} /> Stats & MVP Points</h2>
      <p className="scoring-admin__section-desc">Configure MVP point weights for real-time stats engine</p>

      <h3 className="scoring-admin__subsection-title">MVP Point Weights</h3>
      <div className="scoring-admin__form-grid scoring-admin__form-grid--3col">
        {Object.entries(weights).map(([key, value]) => (
          <div key={key} className="scoring-admin__field">
            <label>{formatWeightLabel(key)}</label>
            <input
              type="number"
              className="scoring-admin__input"
              value={value}
              onChange={e => updateWeights({ [key]: Number(e.target.value) } as Partial<MVPWeights>)}
              step={0.5}
              min={0}
            />
          </div>
        ))}
      </div>

      <div className="scoring-admin__field">
        <label>Min Balls for Strike Rate Bonus</label>
        <input
          type="number"
          className="scoring-admin__input"
          value={config.minBallsForSR || 4}
          onChange={e => setConfig({ ...config, minBallsForSR: Number(e.target.value) })}
          min={1}
        />
        <p className="scoring-admin__help">Batsmen must face at least this many balls to qualify for strike rate bonus</p>
      </div>

      <div className="scoring-admin__field scoring-admin__field--checkbox">
        <label>
          <input
            type="checkbox"
            checked={config.impactSubEnabled || false}
            onChange={e => setConfig({ ...config, impactSubEnabled: e.target.checked })}
          />
          Enable Impact Sub (decided at match time)
        </label>
        <p className="scoring-admin__help">When enabled, teams can substitute one player during the match</p>
      </div>

      <div className="scoring-admin__actions">
        <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={handleSave} disabled={saving}>
          <IoSave size={16} /> {saving ? 'Saving...' : 'Save Stats Config'}
        </button>
      </div>
    </div>
  );
}

function formatWeightLabel(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/^./, s => s.toUpperCase())
    .trim();
}

// ═══════════════════════════════════════════════════════════════════════════════
// OBS WEBSOCKET TAB
// ═══════════════════════════════════════════════════════════════════════════════

const DEFAULT_BUTTON_ICONS = ['▶', '⏸', '⏩', '⏪', '⏭', '⏮', '⏯', '📹', '🔍', '💾', '🎬', '⚡'];
const DEFAULT_BUTTON_COLORS = ['#22c55e', '#f59e0b', '#3b82f6', '#8b5cf6', '#06b6d4', '#ec4899', '#ef4444', '#f97316', '#64748b'];
const PLAYER_STATS_SEQUENCE_OPTIONS: Array<{ key: PlayerStatsSequenceItem; label: string }> = [
  { key: 'player_stats_notes', label: 'Player Stats & Notes' },
  { key: 'stats_fours', label: 'Match fours' },
  { key: 'stats_sixes', label: 'Match sixes' },
  { key: 'stats_sr', label: 'Match strike rate' },
  { key: 'stats_mvp', label: 'Match MVP' },
];
type OBSAdminConnectionMode = 'ip' | 'local' | 'relay';
const OBS_CONNECTION_MODE_OPTIONS: Array<{ key: OBSAdminConnectionMode; label: string; hint: string }> = [
  { key: 'ip', label: 'IP Address', hint: 'Direct connection to OBS using its LAN IP or DNS name.' },
  { key: 'local', label: 'Local', hint: 'Direct connection to OBS running on this computer (127.0.0.1).' },
  { key: 'relay', label: 'Same Wi-Fi', hint: 'Use the live connection from the OBS Dock on the OBS computer.' },
];

interface HotkeyDescriptor {
  raw: string;
  group: string;
  title: string;
  context: string;
}

interface OBSChoice {
  value: string;
  label: string;
  detail?: string;
}

interface OBSChoiceGroup {
  group: string;
  items: OBSChoice[];
}

const OBS_KEY_GROUPS: OBSChoiceGroup[] = [
  {
    group: 'Letters',
    items: Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index)).map(key => ({ value: `OBS_KEY_${key}`, label: key })),
  },
  {
    group: 'Numbers',
    items: Array.from({ length: 10 }, (_, index) => String(index)).map(key => ({ value: `OBS_KEY_${key}`, label: key })),
  },
  {
    group: 'Function keys',
    items: Array.from({ length: 24 }, (_, index) => `F${index + 1}`).map(key => ({ value: `OBS_KEY_${key}`, label: key })),
  },
  {
    group: 'Navigation',
    items: ['UP', 'DOWN', 'LEFT', 'RIGHT', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN', 'INSERT', 'DELETE'].map(key => ({ value: `OBS_KEY_${key}`, label: key.replace('PAGE', 'Page ') })),
  },
  {
    group: 'Control keys',
    items: [
      ['SPACE', 'Space'], ['RETURN', 'Enter'], ['ENTER', 'Numpad Enter'], ['TAB', 'Tab'],
      ['ESCAPE', 'Escape'], ['BACKSPACE', 'Backspace'], ['PAUSE', 'Pause'], ['PRINT', 'Print Screen'],
    ].map(([key, label]) => ({ value: `OBS_KEY_${key}`, label })),
  },
];

function OBSSearchablePicker({
  value,
  groups,
  onChange,
  placeholder,
  ariaLabel,
  allowCustom = true,
  className = '',
}: {
  value: string;
  groups: OBSChoiceGroup[];
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  allowCustom?: boolean;
  className?: string;
}) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const filteredGroups = groups.map(group => ({
    ...group,
    items: group.items.filter(item =>
      `${item.value} ${item.label} ${item.detail || ''} ${group.group}`.toLowerCase().includes(normalizedQuery),
    ),
  })).filter(group => group.items.length > 0);
  const allOptions = groups.flatMap(group => group.items);
  const selected = allOptions.find(item => item.value === value);
  const displayValue = selected?.label || value;
  const customValue = query.trim();
  const isKnownValue = allOptions.some(item => item.value.toLowerCase() === customValue.toLowerCase());

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [open]);

  const choose = (nextValue: string) => {
    onChange(nextValue);
    setQuery('');
    setOpen(false);
  };

  return (
    <div className={`obs-search-picker ${className}`} ref={rootRef}>
      <input
        className="scoring-admin__input obs-search-picker__input"
        type="search"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        value={open ? query : displayValue}
        placeholder={placeholder}
        onFocus={() => { setQuery(''); setOpen(true); }}
        onChange={event => { setQuery(event.target.value); setOpen(true); }}
        onKeyDown={event => {
          if (event.key === 'Escape') setOpen(false);
          if (event.key === 'Enter' && open && query.trim()) {
            event.preventDefault();
            const firstMatch = filteredGroups[0]?.items[0];
            choose(firstMatch?.value || query.trim());
          }
        }}
      />
      {open && (
        <div className="obs-search-picker__menu" id={listId} role="listbox" aria-label={`${ariaLabel} options`}>
          {allowCustom && customValue && !isKnownValue && (
            <button type="button" className="obs-search-picker__option obs-search-picker__option--custom" role="option" onClick={() => choose(customValue)}>
              <span>Use custom value</span>
              <code>{customValue}</code>
            </button>
          )}
          {filteredGroups.map(group => (
            <div className="obs-search-picker__group" key={group.group} role="group" aria-label={group.group}>
              <div className="obs-search-picker__group-title">{group.group}</div>
              {group.items.map(item => (
                <button
                  type="button"
                  className="obs-search-picker__option"
                  key={item.value}
                  role="option"
                  aria-selected={item.value === value}
                  onClick={() => choose(item.value)}
                >
                  <span>{item.label}</span>
                  <code>{item.detail || item.value}</code>
                </button>
              ))}
            </div>
          ))}
          {!filteredGroups.length && !(allowCustom && customValue) && (
            <div className="obs-search-picker__empty">No matching options. Try another search.</div>
          )}
        </div>
      )}
      <small className="obs-search-picker__selected">
        {value ? <>Selected: <code>{value}</code></> : 'Search and select an option'}
      </small>
    </div>
  );
}

function OBSKeySequenceField({
  value,
  onChange,
  compact = false,
}: {
  value?: OBSButtonKeySequence;
  onChange: (value: OBSButtonKeySequence) => void;
  compact?: boolean;
}) {
  return (
    <div className={`obs-key-sequence ${compact ? 'obs-key-sequence--compact' : ''}`}>
      <OBSSearchablePicker
        value={value?.keyId || ''}
        groups={OBS_KEY_GROUPS}
        onChange={keyId => onChange({ ...value, keyId })}
        placeholder="Search keys: F1, Space, Enter…"
        ariaLabel="Search OBS keyboard keys"
      />
      <div className="obs-key-sequence__modifiers" aria-label="Modifier keys">
        {(['shift', 'ctrl', 'alt'] as const).map(modifier => (
          <label key={modifier}>
            <input
              type="checkbox"
              checked={!!value?.[modifier]}
              onChange={event => onChange({ ...value, keyId: value?.keyId || '', [modifier]: event.target.checked })}
            />
            {modifier === 'ctrl' ? 'Ctrl' : modifier.charAt(0).toUpperCase() + modifier.slice(1)}
          </label>
        ))}
      </div>
    </div>
  );
}

function describeHotkey(rawHotkey: string): HotkeyDescriptor {
  const [namespace = 'general', ...rest] = rawHotkey.split('.');
  const tail = rest.length > 0 ? rest.join('.') : rawHotkey;
  const words = tail
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();

  let group = 'General';
  if (namespace.toLowerCase().includes('replaysource')) group = 'Replay Source Plugin';
  else if (namespace.toLowerCase().includes('obsbasic')) group = 'OBS Core';
  else if (namespace.toLowerCase().includes('libobs')) group = 'OBS Sources/Audio';

  const contextParts: string[] = [];
  contextParts.push(`Namespace: ${namespace}`);

  const lowered = rawHotkey.toLowerCase();
  if (lowered.includes('scene')) contextParts.push('Context: Scene control');
  else if (lowered.includes('source')) contextParts.push('Context: Source control');
  else if (lowered.includes('audio') || lowered.includes('mute')) contextParts.push('Context: Audio control');
  else if (lowered.includes('stream') || lowered.includes('record')) contextParts.push('Context: Stream/record control');

  return {
    raw: rawHotkey,
    group,
    title: words || rawHotkey,
    context: contextParts.join(' · '),
  };
}

function OBSWebSocketTab({ config, setConfig, onFeedback, baseUrl, teams }: {
  config: ScoringOverlayConfig;
  setConfig: (c: ScoringOverlayConfig) => void;
  onFeedback: (msg: string) => void;
  baseUrl: string;
  teams: React.ComponentProps<typeof HighlightIntegrationSettings>['teams'];
}) {
  const highlightManagement = useHighlightManagementConfig();
  const [saving, setSaving] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<'disconnected' | 'connected' | 'connecting' | 'error'>('disconnected');
  const [connectionMode, setConnectionMode] = useState<OBSAdminConnectionMode>(() => {
    const stored = localStorage.getItem('obs_admin_connection_mode');
    if (stored === 'ip' || stored === 'local' || stored === 'relay') return stored;
    return /^(localhost|127\.0\.0\.1|::1)$/i.test(config.obsWebSocketConfig?.host || '') ? 'local' : 'ip';
  });
  const [sharedObsConnection, setSharedObsConnection] = useState<OBSConnectionBridgePresence | null>(null);
  const lastSharedOwnerRef = useRef<string | null>(null);
  const configRef = useRef(config);
  configRef.current = config;
  const [connectionDiagnostics, setConnectionDiagnostics] = useState<OBSConnectionDiagnostics>({
    attemptedUrls: [], lastSuccessfulUrl: '', failures: [], lastErrorDetail: '', mixedContentLikely: false, logs: [],
  });
  const [availableHotkeys, setAvailableHotkeys] = useState<string[]>([]);
  const [availableScenes, setAvailableScenes] = useState<string[]>([]);
  const [discoveringHotkeys, setDiscoveringHotkeys] = useState(false);
  const [presetCameraCount, setPresetCameraCount] = useState(2);
  const [presetMobileCameraCount, setPresetMobileCameraCount] = useState(0);
  const [presetMicrophoneCount, setPresetMicrophoneCount] = useState(1);
  const [presetDesktopAudio, setPresetDesktopAudio] = useState(true);
  const [settingUpOBS, setSettingUpOBS] = useState(false);
  const [presetWarnings, setPresetWarnings] = useState<string[]>([]);
  const [currentReplayDirectory, setCurrentReplayDirectory] = useState('');
  const [editingButtonIdx, setEditingButtonIdx] = useState<number | null>(null);
  const [setupChecklistOpen, setSetupChecklistOpen] = useState(false);
  const [setupChecklistAccepted, setSetupChecklistAccepted] = useState(false);
  const setupDialogRef = useRef<HTMLDialogElement>(null);
  const [sharedProfiles, setSharedProfiles] = useState<SharedOBSProfile[]>([]);
  const [sharedProfileName, setSharedProfileName] = useState('');
  const [sharedBusy, setSharedBusy] = useState(false);
  const activeTenantId = getActiveTenant();

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void import('../services/obsService').then(({ obsService }) => {
      if (!active) return;
      unsubscribe = obsService.onConnectionChange(state => {
        setConnectionStatus(state);
        setConnectionDiagnostics(obsService.getConnectionDiagnostics());
      });
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    let unsubscribe = () => {};
    void initializeSharedOBSProfileService().then(() => {
      unsubscribe = sharedOBSProfileService.subscribe(setSharedProfiles);
    }).catch(() => { /* shared profiles are optional */ });
    return () => unsubscribe();
  }, []);

  const groupedHotkeys = useMemo(() => {
    const grouped = new Map<string, HotkeyDescriptor[]>();
    for (const hotkey of availableHotkeys) {
      const descriptor = describeHotkey(hotkey);
      const list = grouped.get(descriptor.group) || [];
      list.push(descriptor);
      grouped.set(descriptor.group, list);
    }
    return Array.from(grouped.entries())
      .map(([group, items]) => ({
        group,
        items: items.sort((a, b) => a.title.localeCompare(b.title)),
      }))
      .sort((a, b) => a.group.localeCompare(b.group));
  }, [availableHotkeys]);

  const searchableHotkeyGroups = useMemo<OBSChoiceGroup[]>(() => groupedHotkeys.map(group => ({
    group: group.group,
    items: group.items.map(item => ({ value: item.raw, label: item.title, detail: `${item.raw} · ${item.context}` })),
  })), [groupedHotkeys]);

  useEffect(() => {
    const dialog = setupDialogRef.current;
    if (!dialog) return;
    if (setupChecklistOpen && !dialog.open) dialog.showModal();
    else if (!setupChecklistOpen && dialog.open) dialog.close();
  }, [setupChecklistOpen]);

  const obsConfig = config.obsWebSocketConfig ?? DEFAULT_OBS_WEBSOCKET_CONFIG;

  const replayConfig: OBSReplayConfig = config.obsReplayConfig ?? EMPTY_OBS_REPLAY_CONFIG;
  const statsSequence = normalizePlayerStatsSequenceConfig(config.playerStatsSequence || DEFAULT_PLAYER_STATS_SEQUENCE_CONFIG);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void realtimeSync.ensureInitialized().then(() => {
      if (!active) return;
      const db = realtimeSync.getDatabase();
      if (!db) return;
      unsubscribe = onValue(ref(db, tenantPath('scoring/obsConnectionBridge')), snapshot => {
        const presence = snapshot.exists() ? snapshot.val() as OBSConnectionBridgePresence : null;
        const shared = obsConnectionBridgeService.isAlive(presence) && !obsConnectionBridgeService.isOwner(presence)
          ? presence
          : null;
        setSharedObsConnection(shared);
        if (!shared) {
          lastSharedOwnerRef.current = null;
          return;
        }

        const latestConfig = configRef.current;
        const latestOBSConfig = latestConfig.obsWebSocketConfig ?? DEFAULT_OBS_WEBSOCKET_CONFIG;
        if (latestOBSConfig.host !== shared.host || latestOBSConfig.port !== shared.port) {
          const nextConfig = {
            ...latestConfig,
            obsWebSocketConfig: { ...latestOBSConfig, host: shared.host, port: shared.port },
          };
          configRef.current = nextConfig;
          setConfig(nextConfig);
        }

        if (lastSharedOwnerRef.current !== shared.ownerId) {
          const nextMode: OBSAdminConnectionMode = shared.ownerType === 'dock'
            ? 'relay'
            : /^(localhost|127\.0\.0\.1|::1)$/i.test(shared.host) ? 'local' : 'ip';
          setConnectionMode(nextMode);
          localStorage.setItem('obs_admin_connection_mode', nextMode);
          lastSharedOwnerRef.current = shared.ownerId;
        }
      }, error => console.warn('[OBS Admin] Could not watch shared connection:', error));
    }).catch(error => console.warn('[OBS Admin] Could not initialize shared connection:', error));
    return () => { active = false; unsubscribe(); };
  }, [setConfig]);

  useEffect(() => {
    const activeConnection = sharedObsConnection;
    if (!activeConnection) return;
    const timer = setInterval(() => {
      if (!obsConnectionBridgeService.isExpired(activeConnection)) return;
      setSharedObsConnection(null);
      lastSharedOwnerRef.current = null;
      const fallbackMode: OBSAdminConnectionMode = /^(localhost|127\.0\.0\.1|::1)$/i.test(activeConnection.host) ? 'local' : 'ip';
      setConnectionMode(fallbackMode);
      localStorage.setItem('obs_admin_connection_mode', fallbackMode);
    }, 1_000);
    return () => clearInterval(timer);
  }, [sharedObsConnection]);

  useEffect(() => {
    if (connectionStatus !== 'connected') return;
    const db = realtimeSync.getDatabase();
    if (!db) return;
    obsConnectionBridgeService.start(db, tenantPath('scoring'), replayConfig);
    obsConnectionBridgeService.updateReplayConfig(replayConfig);
  }, [connectionStatus, replayConfig]);

  const updateOBS = (updates: Partial<OBSWebSocketConfig>) => {
    setConfig({ ...config, obsWebSocketConfig: { ...obsConfig, ...updates } });
  };

  const selectConnectionMode = (mode: OBSAdminConnectionMode) => {
    setConnectionMode(mode);
    localStorage.setItem('obs_admin_connection_mode', mode);
    if (mode === 'local' && obsConfig.host !== '127.0.0.1') updateOBS({ host: '127.0.0.1' });
  };

  const updateReplayConfig = (updates: Partial<OBSReplayConfig>) => {
    setConfig({ ...config, obsReplayConfig: { ...replayConfig, ...updates } });
  };

  const updateStatsSequence = (updates: Partial<typeof statsSequence>) => {
    setConfig({ ...config, playerStatsSequence: { ...statsSequence, ...updates } });
  };

  const applySharedProfile = async (profile: SharedOBSProfile) => {
    const nextConfig = {
      ...config,
      obsSharedProfileId: profile.id,
      obsSharingEnabled: true,
      obsWebSocketConfig: { ...profile.obsWebSocketConfig },
      obsReplayConfig: { ...profile.obsReplayConfig, buttons: [...profile.obsReplayConfig.buttons] },
    };
    setConfig(nextConfig);
    await scoringService.saveOverlayConfig(nextConfig);
    onFeedback(`Shared OBS profile applied: ${profile.name}`);
  };

  const saveSharedProfile = async () => {
    const name = sharedProfileName.trim();
    if (!name) { onFeedback('Enter a shared OBS profile name'); return; }
    setSharedBusy(true);
    try {
      await initializeSharedOBSProfileService();
      const profile = await sharedOBSProfileService.save({
        id: config.obsSharedProfileId,
        name,
        ownerTenantId: activeTenantId,
        obsWebSocketConfig: obsConfig,
        obsReplayConfig: replayConfig,
      });
      const nextConfig = { ...config, obsSharedProfileId: profile.id, obsSharingEnabled: true };
      setConfig(nextConfig);
      await scoringService.saveOverlayConfig(nextConfig);
      setSharedProfileName(profile.name);
      onFeedback('Shared OBS profile saved for reuse across tenants');
    } catch (error) {
      onFeedback(`Failed to save shared OBS profile: ${String(error)}`);
    } finally { setSharedBusy(false); }
  };

  const updateButton = (idx: number, updates: Partial<OBSReplayButton>) => {
    const buttons = [...replayConfig.buttons];
    buttons[idx] = { ...buttons[idx], ...updates };
    updateReplayConfig({ buttons });
  };

  const addButton = () => {
    const newBtn: OBSReplayButton = {
      id: `btn_${Date.now()}`,
      label: 'New Replay Button',
      icon: '▶',
      color: '#3b82f6',
      action: 'hotkey_name',
      hotkeyName: '',
      order: replayConfig.buttons.length,
      enabled: true,
    };
    updateReplayConfig({ buttons: [...replayConfig.buttons, newBtn] });
    setEditingButtonIdx(replayConfig.buttons.length);
  };

  const removeButton = (idx: number) => {
    const buttons = replayConfig.buttons.filter((_, i) => i !== idx);
    updateReplayConfig({ buttons });
    if (editingButtonIdx === idx) setEditingButtonIdx(null);
  };

  const moveButton = (idx: number, dir: -1 | 1) => {
    const buttons = [...replayConfig.buttons];
    const target = idx + dir;
    if (target < 0 || target >= buttons.length) return;
    [buttons[idx], buttons[target]] = [buttons[target], buttons[idx]];
    updateReplayConfig({ buttons: buttons.map((b, i) => ({ ...b, order: i })) });
  };

  const updateSeriesStep = (btnIdx: number, stepIdx: number, updates: Partial<OBSButtonSeriesStep>) => {
    const steps = [...(replayConfig.buttons[btnIdx].series || [])];
    steps[stepIdx] = { ...steps[stepIdx], ...updates };
    updateButton(btnIdx, { series: steps });
  };

  const addSeriesStep = (btnIdx: number) => {
    const steps = [...(replayConfig.buttons[btnIdx].series || [])];
    steps.push({
      id: `step_${Date.now()}_${steps.length}`,
      delayMs: steps.length === 0 ? 0 : 1000,
      action: 'hotkey_name',
      hotkeyName: '',
    });
    updateButton(btnIdx, { series: steps });
  };

  const removeSeriesStep = (btnIdx: number, stepIdx: number) => {
    const steps = (replayConfig.buttons[btnIdx].series || []).filter((_, i) => i !== stepIdx);
    updateButton(btnIdx, { series: steps });
  };

  const moveSeriesStep = (btnIdx: number, stepIdx: number, dir: -1 | 1) => {
    const steps = [...(replayConfig.buttons[btnIdx].series || [])];
    const target = stepIdx + dir;
    if (target < 0 || target >= steps.length) return;
    [steps[stepIdx], steps[target]] = [steps[target], steps[stepIdx]];
    updateButton(btnIdx, { series: steps });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await scoringService.saveOverlayConfig(config);
      onFeedback('OBS config saved');
    } catch (err) {
      onFeedback(`Save failed: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleConnect = async () => {
    if (connectionMode === 'relay') {
      onFeedback(sharedObsConnection
        ? `OBS is connected from the Dock at ${sharedObsConnection.host}:${sharedObsConnection.port}. Connect directly here for scene setup and hotkey discovery.`
        : 'Connect from the OBS Dock first, then this tab will sync its connection details.');
      return;
    }
    setConnectionStatus('connecting');
    try {
      const { obsService } = await import('../services/obsService');
      const host = connectionMode === 'local' ? '127.0.0.1' : obsConfig.host;
      if (host !== obsConfig.host) updateOBS({ host });
      const ok = await obsService.connect(host, obsConfig.port, obsConfig.password);
      setConnectionDiagnostics(obsService.getConnectionDiagnostics());
      setConnectionStatus(ok ? 'connected' : 'error');
      if (ok) {
        try {
          const scenes = await obsService.refreshScenes();
          setAvailableScenes(scenes);
          const directory = await obsService.request<{ recordDirectory?: string }>('GetRecordDirectory').catch(() => null);
          if (directory?.recordDirectory) setCurrentReplayDirectory(directory.recordDirectory);
          onFeedback(scenes.length ? `Connected to OBS; loaded ${scenes.length} scenes` : 'Connected to OBS; no scenes were returned');
        } catch (error) {
          setAvailableScenes([]);
          onFeedback(`Connected to OBS, but scene discovery failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else {
        onFeedback(obsService.getLastErrorDetail() || 'Failed to connect to OBS');
      }
    } catch {
      setConnectionStatus('error');
      const { obsService } = await import('../services/obsService');
      setConnectionDiagnostics(obsService.getConnectionDiagnostics());
      onFeedback(obsService.getLastErrorDetail() || 'Failed to connect to OBS');
    }
  };

  const handleDisconnect = async () => {
    const { obsService } = await import('../services/obsService');
    obsService.disconnect();
    setConnectionStatus('disconnected');
    setConnectionDiagnostics(obsService.getConnectionDiagnostics());
    setAvailableScenes([]);
    setAvailableHotkeys([]);
    onFeedback('Disconnected from OBS');
  };

  const handleRefreshScenes = async () => {
    if (connectionStatus !== 'connected') { onFeedback('Connect to OBS first'); return; }
    const { obsService } = await import('../services/obsService');
    try {
      const scenes = await obsService.refreshScenes();
      setConnectionDiagnostics(obsService.getConnectionDiagnostics());
      setAvailableScenes(scenes);
      onFeedback(scenes.length ? `Loaded ${scenes.length} OBS scenes` : 'No scenes returned by OBS');
    } catch (error) {
      setConnectionDiagnostics(obsService.getConnectionDiagnostics());
      onFeedback(`Scene discovery failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleMatchSetup = async () => {
    if (connectionStatus !== 'connected') { onFeedback('Connect to OBS before Match Setup'); return; }
    setSettingUpOBS(true);
    setPresetWarnings([]);
    try {
      const result = await obsStreamingPresetService.createCricketMatchSetup({
        cameraCount: presetCameraCount,
        mobileCameraCount: presetMobileCameraCount,
        microphoneCount: presetMicrophoneCount,
        includeDesktopAudio: presetDesktopAudio,
        replayDurationSeconds: obsConfig.replayDurationSeconds,
        drsDurationSeconds: replayConfig.drsDurationSeconds || 40,
        overlayUrl: `${baseUrl}/cricket/scorer/obs-overlay`,
        replayDirectory: replayConfig.replayDirectory,
        matchHighlightsEnabled: replayConfig.matchHighlightsEnabled,
        saveSuperMovements: replayConfig.saveSuperMovements,
        automaticHighlights: replayConfig.automaticHighlights,
        highlightSceneName: replayConfig.highlightSceneName,
        overBreakSceneName: replayConfig.overBreakSceneName,
        interruptionHighlights: true,
        interruptionSceneName: highlightManagement?.interruption.sceneName,
        interruptionOverlayUrl: `${baseUrl}/cricket/scorer/obs-interruption`,
      });
      if (result.replayDirectory) setCurrentReplayDirectory(result.replayDirectory);
      const setupWarnings = [...result.warnings];
      try {
        const scenes = await (await import('../services/obsService')).obsService.refreshScenes();
        setAvailableScenes(scenes);
      } catch (error) {
        setupWarnings.push(`Scene list refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      const buttons = [...replayConfig.buttons];
      for (const presetButton of obsStreamingPresetService.getPresetReplayButtons(result.replayDurationSeconds, replayConfig)) {
        const existingIndex = buttons.findIndex(button => button.id === presetButton.id);
        if (existingIndex < 0) {
          buttons.push({ ...presetButton, order: buttons.length });
        } else {
          const existing = buttons[existingIndex];
          buttons[existingIndex] = {
            ...presetButton,
            label: existing.label,
            icon: existing.icon,
            color: existing.color,
            order: existing.order,
            enabled: existing.enabled,
            showInDock: existing.showInDock ?? true,
          };
        }
      }
      const nextReplayConfig: OBSReplayConfig = {
        ...replayConfig,
        replaySceneName: CRICKET_REPLAY_SCENE,
        drsSceneName: 'Cricket - DRS',
        drsMediaInputName: replayConfig.drsMediaInputName || CRICKET_DRS_MEDIA_INPUT,
        drsDurationSeconds: replayConfig.drsDurationSeconds || 40,
        liveSceneName: replayConfig.liveSceneName || CRICKET_LIVE_SCENE,
        replayDirectory: replayConfig.replayDirectory || result.replayDirectory,
        instantReplaySourceName: result.replaySourceName,
        instantReplaySourceNames: result.replaySourceNames,
        replayDurationSeconds: result.replayDurationSeconds,
        buttons,
      };
      const nextConfig: ScoringOverlayConfig = {
        ...config,
        obsReplayConfig: nextReplayConfig,
        obsWebSocketConfig: { ...obsConfig, replayDurationSeconds: result.replayDurationSeconds },
      };
      if (obsConfig.autoReplay) {
        const attachReplayAction = (animation: AnimationConfig | undefined, defaults: AnimationConfig): AnimationConfig => ({
          ...defaults,
          ...animation,
          actionMode: 'animation_and_obs',
          obsActionButtonId: 'cricket-preset-instant-replay',
        });
        nextConfig.fourAnimation = attachReplayAction(config.fourAnimation, { type: 'css', enabled: true, durationMs: 3000, text: 'FOUR!', color: '#22c55e', scale: 1 });
        nextConfig.sixAnimation = attachReplayAction(config.sixAnimation, { type: 'css', enabled: true, durationMs: 4000, text: 'SIX!', color: '#8b5cf6', scale: 1.2 });
        nextConfig.wicketAnimation = attachReplayAction(config.wicketAnimation, { type: 'css', enabled: true, durationMs: 4000, text: 'OUT!', color: '#ef4444', scale: 1 });
      } else {
        const clearPresetReplayAction = (animation?: AnimationConfig): AnimationConfig | undefined => {
          if (animation?.obsActionButtonId !== 'cricket-preset-instant-replay') return animation;
          const { actionMode: _actionMode, obsActionButtonId: _buttonId, obsActionDelayMs: _delay, ...remaining } = animation;
          return remaining;
        };
        nextConfig.fourAnimation = clearPresetReplayAction(config.fourAnimation);
        nextConfig.sixAnimation = clearPresetReplayAction(config.sixAnimation);
        nextConfig.wicketAnimation = clearPresetReplayAction(config.wicketAnimation);
      }
      setConfig(nextConfig);
      await scoringService.saveOverlayConfig(nextConfig);
      if (nextConfig.obsSharingEnabled && nextConfig.obsSharedProfileId) {
        const sharedProfile = await sharedOBSProfileService.get(nextConfig.obsSharedProfileId);
        if (sharedProfile) {
          await sharedOBSProfileService.save({
            ...sharedProfile,
            obsWebSocketConfig: nextConfig.obsWebSocketConfig || obsConfig,
            obsReplayConfig: nextReplayConfig,
          });
        }
      }
      setPresetWarnings(setupWarnings);
      onFeedback(setupWarnings.length
        ? `Created ${result.scenes.length} scenes; review ${setupWarnings.length} setup note(s) below`
        : `OBS Match Setup complete: ${result.scenes.length} scenes created`);
    } catch (error) {
      onFeedback(`OBS Match Setup failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSettingUpOBS(false);
    }
  };

  const handleDiscoverHotkeys = async () => {
    if (connectionStatus !== 'connected') {
      onFeedback('Connect to OBS first');
      return;
    }
    setDiscoveringHotkeys(true);
    try {
      const { obsService } = await import('../services/obsService');
      const hotkeys = await obsService.getHotkeyList();
      setAvailableHotkeys(hotkeys);
      onFeedback(`Found ${hotkeys.length} hotkeys`);
    } catch {
      onFeedback('Failed to fetch hotkeys');
    } finally {
      setDiscoveringHotkeys(false);
    }
  };

  const dockUrl = `${baseUrl}/cricket/scorer/obs-dock`;

  const copyDockUrl = () => {
    navigator.clipboard.writeText(dockUrl)
      .then(() => onFeedback('Dock URL copied!'))
      .catch(() => onFeedback('Copy failed — select the URL manually'));
  };

  return (
    <div className="scoring-admin__section obs-ws-settings">
      <div className="obs-ws-settings__header">
        <div>
          <h2 className="scoring-admin__section-title"><IoLink size={20} /> OBS WebSocket &amp; Replay Control</h2>
          <p className="scoring-admin__section-desc">
            Connect to OBS Studio (WebSocket 5.x) for replay buffer control and Replay Source plugin integration.
            Works over Wi-Fi when this browser and OBS can reach each other on the network.
          </p>
        </div>
        <button type="button" className="scoring-admin__btn scoring-admin__btn--primary obs-ws-settings__save" onClick={handleSave} disabled={saving} aria-busy={saving || undefined}>
          <IoSave size={16} /> {saving ? 'Saving…' : 'Save OBS Settings'}
        </button>
      </div>

      <div className="scoring-admin__form-card">
        <h3 className="scoring-admin__subsection-title">Shared OBS Settings</h3>
        <p className="scoring-admin__hint">Store common WebSocket and replay settings once under the platform profile, then reuse them from any tenant slug.</p>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label>Shared profile</label>
            <select
              className="scoring-admin__select"
              value={config.obsSharedProfileId || ''}
              onChange={e => {
                const profile = sharedProfiles.find(item => item.id === e.target.value);
                if (profile) void applySharedProfile(profile).catch(error => onFeedback(`Failed to apply shared OBS profile: ${String(error)}`));
                else {
                  const nextConfig = { ...config, obsSharedProfileId: undefined, obsSharingEnabled: false };
                  setConfig(nextConfig);
                  void scoringService.saveOverlayConfig(nextConfig).catch(error => onFeedback(`Failed to disable shared OBS profile: ${String(error)}`));
                }
              }}
            >
              <option value="">Use tenant-local OBS settings</option>
              {sharedProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name} · {profile.ownerTenantId}</option>)}
            </select>
          </div>
          <div className="scoring-admin__field">
            <label>Profile name</label>
            <input className="scoring-admin__input" value={sharedProfileName} onChange={e => setSharedProfileName(e.target.value)} placeholder="e.g. Main Broadcast OBS" />
          </div>
        </div>
        <div className="scoring-admin__actions">
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={saveSharedProfile} disabled={sharedBusy}>
            <IoSave size={16} /> {sharedBusy ? 'Saving…' : 'Save Shared OBS Profile'}
          </button>
          {config.obsSharingEnabled && <span className="scoring-admin__hint">Shared profile active for this tenant.</span>}
        </div>
      </div>

      {/* ── Add to OBS Dock ── */}
      <div className="obs-dock-url-card">
        <div className="obs-dock-url-card__header">
          <span className="obs-dock-url-card__badge">📺 OBS Custom Browser Dock URL</span>
          <span className="obs-dock-url-card__hint">Universal — pick any match from inside the dock</span>
        </div>
        <div className="obs-dock-url-card__row">
          <code className="obs-dock-url-card__url" title="Select all and copy">{dockUrl}</code>
          <button className="obs-dock-url-card__copy" onClick={copyDockUrl}>
            📋 Copy
          </button>
          <button className="obs-dock-url-card__open" onClick={() => globalThis.open(dockUrl, '_blank')}>
            ↗
          </button>
        </div>
        <ol className="obs-dock-url-card__steps">
          <li>OBS → <strong>Docks</strong> menu → <strong>Custom Browser Docks…</strong></li>
          <li>Click <strong>+</strong>, name it e.g. <em>Cricket Control</em>, paste the URL above → <strong>Apply</strong></li>
          <li>Inside the dock: select your match, then enter the OBS host below and click <strong>Connect</strong></li>
        </ol>
      </div>

      <section className="obs-ws-group">
        <div className="obs-ws-group__header">
          <h3 className="scoring-admin__subsection-title">Connection</h3>
          <div className="scoring-admin__connection-status">
            <span className={`scoring-admin__status-dot scoring-admin__status-dot--${connectionStatus === 'connected' || sharedObsConnection ? 'connected' : connectionStatus}`} />
            <span>{connectionStatus === 'connected'
              ? 'Connected to OBS'
              : sharedObsConnection
                ? `Connected from OBS ${sharedObsConnection.ownerType === 'dock' ? 'Dock' : 'another tab'} · ${sharedObsConnection.host}:${sharedObsConnection.port}`
                : connectionStatus === 'connecting' ? 'Connecting…' : connectionStatus === 'error' ? 'Connection Error' : 'Disconnected'}</span>
          </div>
        </div>
      <p className="scoring-admin__hint obs-ws-mode-hint">
        {OBS_CONNECTION_MODE_OPTIONS.find(option => option.key === connectionMode)?.hint}
      </p>
      {sharedObsConnection && (
        <div className="obs-ws-shared-connection" role="status">
          <strong>OBS connection synced from the {sharedObsConnection.ownerType === 'dock' ? 'OBS Dock' : 'other tab'}.</strong>
          <span>Host and port were copied into this Admin configuration. Save to keep them. Scene setup and hotkey discovery still require a direct connection from this tab.</span>
        </div>
      )}
      {connectionDiagnostics.logs.length > 0 && (
        <details className="scoring-admin__form-card obs-connection-log" open={connectionStatus === 'error'}>
          <summary>OBS connection diagnostics ({connectionDiagnostics.logs.length})</summary>
          {connectionDiagnostics.lastErrorDetail && <p className="obs-connection-log__error" role="alert">{connectionDiagnostics.lastErrorDetail}</p>}
          {connectionDiagnostics.mixedContentLikely && (
            <p className="scoring-admin__hint">
              This page is HTTPS but OBS WebSocket is usually plain WS. Browsers block secure-page-to-insecure-LAN sockets. For production, connect the OBS dock on the OBS computer and use Same Wi-Fi relay, or expose a trusted WSS reverse proxy.
            </p>
          )}
          {connectionDiagnostics.attemptedUrls.length > 0 && (
            <p className="scoring-admin__hint">Tried: {connectionDiagnostics.attemptedUrls.join(' → ')}</p>
          )}
          {connectionDiagnostics.lastSuccessfulUrl && <p className="scoring-admin__hint">Connected endpoint: {connectionDiagnostics.lastSuccessfulUrl}</p>}
          <ol className="obs-connection-log__entries" aria-label="OBS connection log">
            {[...connectionDiagnostics.logs].reverse().map((entry, index) => (
              <li key={`${entry.timestamp}-${index}`} data-level={entry.level}>
                <time dateTime={new Date(entry.timestamp).toISOString()}>{new Date(entry.timestamp).toLocaleTimeString()}</time>
                <span>{entry.message}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      <p className="scoring-admin__hint">
        Enable <strong>Tools → WebSocket Server Settings</strong> in OBS, verify the port and password there, and allow inbound OBS traffic through the host firewall. The OBS computer and this browser must be able to reach each other over the network.
      </p>

      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field">
          <label>OBS Host (LAN IP or localhost)</label>
          <input
            type="text"
            className="scoring-admin__input"
            value={connectionMode === 'local' ? '127.0.0.1' : obsConfig.host}
            onChange={e => updateOBS({ host: e.target.value })}
            placeholder="192.168.1.x or localhost"
            disabled={connectionMode === 'local' || connectionMode === 'relay'}
          />
          <small className="scoring-admin__hint">Local dev: enter the OBS computer LAN IP. HTTPS production needs a trusted wss:// endpoint or use the OBS dock's Same Wi-Fi relay.</small>
        </div>
        <div className="scoring-admin__field">
          <label>Port</label>
          <input
            type="number"
            className="scoring-admin__input"
            value={obsConfig.port}
            onChange={e => updateOBS({ port: Number(e.target.value) })}
            disabled={connectionMode === 'relay'}
          />
          <small className="scoring-admin__hint">OBS WebSocket default: 4455. For a WSS reverse proxy, use the proxy port.</small>
        </div>
        <div className="scoring-admin__field">
          <label>Password (optional)</label>
          <input
            type="password"
            className="scoring-admin__input"
            value={obsConfig.password || ''}
            onChange={e => updateOBS({ password: e.target.value || undefined })}
            placeholder="OBS WebSocket password"
            disabled={connectionMode === 'relay'}
          />
        </div>
      </div>

      <div className="scoring-admin__actions obs-ws-connection-actions">
        <div className="obs-ws-mode-switch" role="group" aria-label="OBS connection type">
          {OBS_CONNECTION_MODE_OPTIONS.map(option => (
            <button
              key={option.key}
              type="button"
              className={`obs-ws-mode-btn ${connectionMode === option.key ? 'obs-ws-mode-btn--active' : ''}`}
              aria-pressed={connectionMode === option.key}
              title={option.hint}
              onClick={() => selectConnectionMode(option.key)}
              disabled={connectionStatus === 'connecting'}
            >
              {option.label}
            </button>
          ))}
        </div>
        <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={handleConnect} disabled={connectionStatus === 'connecting' || connectionMode === 'relay'}>
          <IoLink size={16} /> {connectionMode === 'relay'
            ? sharedObsConnection ? 'OBS Dock connected' : 'Waiting for OBS Dock'
            : connectionStatus === 'connecting' ? 'Connecting…' : connectionStatus === 'connected' ? 'Reconnect' : 'Connect & Test'}
        </button>
        {connectionStatus === 'connected' && (
          <button type="button" className="scoring-admin__btn scoring-admin__btn--danger" onClick={() => void handleDisconnect()}>
            Disconnect
          </button>
        )}
        <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={handleDiscoverHotkeys} disabled={discoveringHotkeys || connectionStatus !== 'connected'}>
          {discoveringHotkeys ? 'Discovering…' : `🔍 Discover Hotkeys (${availableHotkeys.length})`}
        </button>
      </div>
      </section>

      {groupedHotkeys.length > 0 && (
        <div className="scoring-admin__form-card obs-ws-hotkey-library">
          <h3 className="scoring-admin__subsection-title">Discovered Hotkeys (Grouped Context)</h3>
          <p className="scoring-admin__hint">Use this list to identify scene/source/general mappings before assigning replay buttons.</p>
          <div style={{ display: 'grid', gap: '0.75rem', maxHeight: 260, overflow: 'auto', paddingRight: 4 }}>
            {groupedHotkeys.map(group => (
              <div key={group.group} style={{ border: '1px solid rgba(148, 163, 184, 0.2)', borderRadius: 8, padding: '0.6rem 0.75rem' }}>
                <div style={{ fontWeight: 700, marginBottom: '0.4rem' }}>{group.group}</div>
                {group.items.map(item => (
                  <div key={item.raw} style={{ marginBottom: '0.35rem' }}>
                    <div style={{ fontSize: '0.86rem', fontWeight: 600 }}>{item.title}</div>
                    <div className="scoring-admin__hint" style={{ fontSize: '0.74rem' }}>{item.context}</div>
                    <code style={{ fontSize: '0.72rem', opacity: 0.8 }}>{item.raw}</code>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="scoring-admin__form-card" style={{ marginBottom: '1.25rem' }}>
        <h3 className="scoring-admin__subsection-title">Player Stats &amp; Notes Rotation</h3>
        <p className="scoring-admin__hint">Rotate selected player leaderboards and scorer-entered notes over the OBS overlay during live play.</p>
        <div className="scoring-admin__field scoring-admin__field--checkbox">
          <label>
            <input
              type="checkbox"
              checked={statsSequence.enabled}
              onChange={e => updateStatsSequence({ enabled: e.target.checked })}
            />
            Show selected stats in sequence automatically
          </label>
        </div>
        <div className="scoring-admin__form-grid">
          {PLAYER_STATS_SEQUENCE_OPTIONS.map(option => (
            <div key={option.key} className="scoring-admin__field scoring-admin__field--checkbox">
              <label>
                <input
                  type="checkbox"
                  checked={statsSequence.items.includes(option.key)}
                  onChange={e => {
                    const selected = new Set(statsSequence.items);
                    if (e.target.checked) selected.add(option.key);
                    else selected.delete(option.key);
                    updateStatsSequence({ items: Array.from(selected) });
                  }}
                />
                {option.label}
              </label>
            </div>
          ))}
          <div className="scoring-admin__field">
            <label>Display each stat (ms)</label>
            <input className="scoring-admin__input" type="number" min={1000} max={60000} step={500} value={statsSequence.displayDurationMs} onChange={e => updateStatsSequence({ displayDurationMs: Number(e.target.value) })} />
          </div>
          <div className="scoring-admin__field">
            <label>Gap between stats (ms)</label>
            <input className="scoring-admin__input" type="number" min={0} max={30000} step={250} value={statsSequence.gapBetweenItemsMs} onChange={e => updateStatsSequence({ gapBetweenItemsMs: Number(e.target.value) })} />
          </div>
          <div className="scoring-admin__field">
            <label>Repeat sequence every (seconds)</label>
            <input className="scoring-admin__input" type="number" min={10} max={600} step={5} value={statsSequence.repeatIntervalMs / 1000} onChange={e => updateStatsSequence({ repeatIntervalMs: Number(e.target.value) * 1000 })} />
          </div>
        </div>
      </div>

      <div className="scoring-admin__form-card obs-ws-setup-panel">
        <h3 className="scoring-admin__subsection-title">Cricket Match Setup</h3>
        <p className="scoring-admin__hint">
          Create or reuse the <strong>Cricket Match Streaming</strong> scene collection, then build camera, audio, mobile, replay and DRS scenes. Existing generated scenes and sources are reused.
        </p>
        <div className="scoring-admin__form-grid">
          <div className="scoring-admin__field">
            <label>Video cameras</label>
            <input className="scoring-admin__input" type="number" min={1} max={8} value={presetCameraCount} onChange={event => setPresetCameraCount(Math.max(1, Math.min(8, Number(event.target.value) || 1)))} />
          </div>
          <div className="scoring-admin__field">
            <label>Mobile cameras</label>
            <input className="scoring-admin__input" type="number" min={0} max={4} value={presetMobileCameraCount} onChange={event => setPresetMobileCameraCount(Math.max(0, Math.min(4, Number(event.target.value) || 0)))} />
          </div>
          <div className="scoring-admin__field">
            <label>Microphone inputs</label>
            <input className="scoring-admin__input" type="number" min={0} max={4} value={presetMicrophoneCount} onChange={event => setPresetMicrophoneCount(Math.max(0, Math.min(4, Number(event.target.value) || 0)))} />
          </div>
          <div className="scoring-admin__field scoring-admin__field--checkbox">
            <label><input type="checkbox" checked={presetDesktopAudio} onChange={event => setPresetDesktopAudio(event.target.checked)} /> Include desktop audio</label>
          </div>
          <div className="scoring-admin__field scoring-admin__field--checkbox">
            <label><input type="checkbox" checked={!!replayConfig.matchHighlightsEnabled} onChange={event => updateReplayConfig({ matchHighlightsEnabled: event.target.checked })} />Match Highlights (VLC playlist)</label>
          </div>
          <div className="scoring-admin__field scoring-admin__field--checkbox">
            <label><input type="checkbox" checked={!!replayConfig.saveSuperMovements} onChange={event => updateReplayConfig({ saveSuperMovements: event.target.checked })} />Save Super Movements Replay Folder</label>
          </div>
        </div>
        <p className="scoring-admin__hint obs-ws-setup-panel__summary">
          OBS will create capture sources with default device settings. Choose the camera, microphone and Starting Soon window targets in each source's Properties. Every generated output scene includes the shared Audio scene. Mobile scenes are added only when the DroidCam OBS source is installed. Starting Soon includes a looping Media Source; choose its clip in Properties. The Replay scene contains the Camera 1 Replay scene with a non-looping 60% Media Source; VLC is isolated in a fallback scene.
        </p>
        <div className="obs-setup-notes" role="note">
          <div className="obs-setup-notes__heading">
            <strong>Before you build scenes</strong>
            <span>Review these OBS requirements</span>
          </div>
          <ul>
            <li><strong>Instant replay:</strong> Install and enable the OBS Replay Source (Instant Replay) plugin for plugin playback hotkeys. OBS Replay Buffer saving remains available without it.</li>
            {presetMobileCameraCount > 0 && <li><strong>Mobile cameras selected:</strong> Install and enable the DroidCam OBS plugin before setup. The mobile capture sources are created only when OBS advertises the plugin.</li>}
            <li><strong>Replay video:</strong> Install VLC and enable OBS's VLC Video Source for the best replay-source compatibility. The preset also adds a standard Media Source fallback.</li>
            <li><strong>Device assignment:</strong> After setup, choose the physical camera, microphone, Starting Soon window, and media clip in each source's OBS Properties.</li>
            {(replayConfig.saveSuperMovements || replayConfig.matchHighlightsEnabled) && <li>
              <strong>Super Movements and Match Highlights:</strong> <a href="/assets/obs-super-movements.py" download>Download the OBS Python script</a>, configure a compatible Python installation in OBS Tools → Scripts → Python Settings, then add the script in Tools → Scripts. Run Match Setup with the flags selected. Super Movements copies the exact replay file at its original normal speed into a sibling Super Movements folder beside Cricket Replays. The script creates that folder and refreshes the Match Highlights VLC playlist. Keep an OBS-connected admin page or dock open for replay control. Use Go Live to leave highlights.
            </li>}
          </ul>
        </div>
        <details className="obs-match-guide" open>
          <summary>Full Match Setup and Replay Guide</summary>
          <ol>
            <li>
              <strong>Connect to the OBS computer.</strong>
              <span> OBS WebSocket is built into OBS Studio. Enable it from <em>Tools → WebSocket Server Settings</em>, confirm the port/password, and use the correct direct connection for the computer running OBS. Match Setup and hotkey discovery need a direct Admin connection; Same Wi-Fi relays control commands but cannot build scenes from this tab.</span>
            </li>
            <li>
              <strong>Install playback dependencies.</strong>
              <span> Install VLC on the OBS computer and confirm OBS offers a VLC Video Source; restart OBS after installing VLC if needed. The Replay Source (Instant Replay) plugin is optional for this preset's file-based replay buttons; install it only if you want to map its own plugin hotkeys. If Mobile cameras is above zero, install and enable the DroidCam OBS plugin before setup.</span>
            </li>
            <li>
              <strong>Create the replay folder on the OBS computer.</strong>
              <span> Use File Explorer/Finder to create a real, writable folder before entering it here. Suggested paths:</span>
              <code className="obs-match-guide__path">Windows: C:\Users\&lt;OBS-user&gt;\Desktop\Cricket Replays</code>
              <code className="obs-match-guide__path">macOS: /Users/&lt;OBS-user&gt;/Desktop/Cricket Replays</code>
              <span>Use the OBS computer's account and an absolute local path. Match Setup tells OBS to use that directory, but it does not create the folder. Make sure the OBS account can write there and that free disk space is available.</span>
            </li>
            <li>
              <strong>Enable and size OBS Replay Buffer.</strong>
              <span> In OBS open <em>Settings → Output → Replay Buffer</em>, enable it, and set the maximum replay time (20–30 seconds is a practical starting point). Set this to match <em>Replay Buffer Duration</em> below. Match Setup reads OBS's actual buffer duration when available and starts the buffer if it is stopped; it does not replace the Output settings.</span>
            </li>
            <li>
              <strong>Set the path and options here, then run Match Setup.</strong>
              <span> Enter the folder path in <em>Replay output folder on OBS computer</em>, choose camera/audio counts, then press <em>Match Setup</em> and confirm the preflight. The preset selects the Cricket Match Streaming collection, creates the Live/Replay/DRS/Starting Soon/audio scenes and replay sources, and saves the configuration. Read any setup warnings before going live.</span>
            </li>
            <li>
              <strong>Assign the physical sources in OBS.</strong>
              <span> Open each generated camera, microphone, DroidCam, and Starting Soon capture source's <em>Properties</em> and choose its actual device/window. Choose the Starting Soon media clip there too. In <em>Cricket - Camera 1 Replay</em>, select <em>Cricket Replay Media</em>, verify its speed is 60%, and keep looping off. Match Setup places it inside <em>Cricket - Replay</em>; OBS fills that source with the latest saved replay file. The separate <em>Cricket - Replay VLC Fallback</em> scene is available if VLC is preferred. Keep the shared Cricket Audio scene included in generated output scenes.</span>
            </li>
            <li>
              <strong>Test a complete replay before the match.</strong>
              <span> Start streaming/recording a short test scene and confirm the OBS Replay Buffer indicator is active. From the OBS Control Dock press <em>Start Replay Buffer</em> if needed, then <em>Test Replay</em>. Its preset sequence saves the buffer, waits 0.8 seconds, switches to <em>Cricket - Replay</em>, lets the 60% replay media play once, sends <em>Pause</em> to <em>Cricket Replay Media</em>, then returns to <em>Cricket - Live</em>. At 60% speed the pause wait is approximately 1.67× the saved buffer duration. OBS's saved-file event updates/restarts the media source automatically.</span>
            </li>
            <li>
              <strong>Use Super Movements and Match Highlights.</strong>
              <span> In Cricket Match Setup, enable either or both options, then run <em>Match Setup</em> again so OBS receives the selected settings. These are manual dock actions; they do not automatically play after every boundary or wicket.</span>
              <ul>
                <li><strong>Save Super Movements:</strong> <a href="/assets/obs-super-movements.py" download>Download the OBS Python script</a>, select a Python version compatible with your OBS release under <em>Tools → Scripts → Python Settings</em>, and load it from <em>Tools → Scripts</em>. Keep OBS open with the script loaded and Replay Buffer enabled. In the OBS Control Dock choose <em>Super Movements</em>. The dock saves the current buffer; the script copies that exact saved file at its original speed to a <em>Super Movements</em> folder beside <em>Cricket Replays</em>. Only the on-air replay scene plays slowed at 60%.</li>
                <li><strong>Match Highlights:</strong> This creates a <em>Match Highlights</em> scene with a non-looping, non-shuffled VLC playlist reading from the <em>Super Movements</em> folder. Enable <em>Save Super Movements</em> as well to populate it with new clips; with only Match Highlights enabled, it can play files already in that folder but does not create new ones. Choose <em>Match Highlights</em> in the OBS Control Dock to show the playlist, then press <em>Go Live</em> to return to the live scene.</li>
              </ul>
              <span>Test both buttons before broadcast. If a copy fails, check the hidden <em>Cricket Super Movements Control</em> source exists, the script is loaded, the replay folder is writable, and the OBS computer has free disk space. Check the OBS script log for copy or playlist errors.</span>
            </li>
            <li>
              <strong>Enable automatic boundary/wicket replays last.</strong>
              <span> After the manual test succeeds, enable <em>Auto-trigger OBS replay buffer save on boundaries &amp; wickets</em>, set the event replay delay if needed, save OBS settings, and test another event. The wicket/boundary animation runs first; the configured Instant Replay action then follows its own save → Replay scene → play once → pause → Live sequence. Duplicate button presses are suppressed while the same replay is running.</span>
            </li>
          </ol>
        </details>
        <div className="scoring-admin__actions">
          <button className="scoring-admin__btn scoring-admin__btn--primary" onClick={() => { setSetupChecklistAccepted(false); setSetupChecklistOpen(true); }} disabled={settingUpOBS || connectionStatus !== 'connected'}>
            {settingUpOBS ? 'Building OBS scenes…' : 'Match Setup'}
          </button>
          <span className="scoring-admin__hint">A confirmation checklist appears before any OBS changes are made.</span>
        </div>
        <dialog
          className="obs-setup-dialog"
          ref={setupDialogRef}
          aria-labelledby="obs-setup-dialog-title"
          onCancel={event => { event.preventDefault(); setSetupChecklistOpen(false); }}
          onClick={event => { if (event.target === event.currentTarget) setSetupChecklistOpen(false); }}
        >
          <div className="obs-setup-dialog__content">
            <div className="obs-setup-dialog__eyebrow">OBS MATCH SETUP</div>
            <h3 id="obs-setup-dialog-title">Confirm your OBS preflight</h3>
            <p>Match Setup will create or update scenes and sources in the connected OBS collection. It cannot install plugins or choose hardware devices for you.</p>
            <ul className="obs-setup-dialog__checklist">
              <li>Replay Source (Instant Replay) plugin is installed if you need plugin playback hotkeys.</li>
              {presetMobileCameraCount > 0 && <li>DroidCam OBS plugin is installed for the selected mobile cameras.</li>}
              <li>VLC and OBS VLC Video Source are installed for the most compatible replay playback.</li>
              <li>You are ready to choose cameras, microphones, the Starting Soon window, and the media clip in OBS Properties.</li>
            </ul>
            <label className="obs-setup-dialog__acknowledgement">
              <input type="checkbox" checked={setupChecklistAccepted} onChange={event => setSetupChecklistAccepted(event.target.checked)} />
              I reviewed these notes and understand any missing plugin or device must be configured in OBS.
            </label>
            <div className="obs-setup-dialog__actions">
              <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={() => setSetupChecklistOpen(false)}>Go back</button>
              <button
                className="scoring-admin__btn scoring-admin__btn--primary"
                disabled={!setupChecklistAccepted || settingUpOBS}
                onClick={() => { setSetupChecklistOpen(false); void handleMatchSetup(); }}
              >
                {settingUpOBS ? 'Building scenes…' : 'Confirm & build scenes'}
              </button>
            </div>
          </div>
        </dialog>
        {presetWarnings.length > 0 && (
          <ul className="scoring-admin__hint" role="status">
            {presetWarnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
          </ul>
        )}
      </div>

      <section className="obs-ws-group obs-ws-scene-group">
      <div className="obs-ws-subgroup">
      <h3 className="scoring-admin__subsection-title">Replay &amp; DRS Scene Mapping</h3>
      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field">
          <label htmlFor="drs-duration">DRS Capture Duration (seconds)</label>
          <input id="drs-duration" className="scoring-admin__input" type="number" min={5} max={120} value={replayConfig.drsDurationSeconds || 40} onChange={event => updateReplayConfig({ drsDurationSeconds: Math.max(5, Math.min(120, Number(event.target.value) || 40)) })} />
        </div>
        <div className="scoring-admin__field">
          <label htmlFor="drs-frame-step">Frames per Review Step</label>
          <input id="drs-frame-step" className="scoring-admin__input" type="number" min={1} max={120} step={1} value={replayConfig.drsFrameStep || 1} onChange={event => updateReplayConfig({ drsFrameStep: Math.max(1, Math.min(120, Math.round(Number(event.target.value) || 1))) })} />
        </div>
        <div className="scoring-admin__field">
          <label htmlFor="drs-fps">Replay Video FPS</label>
          <input id="drs-fps" className="scoring-admin__input" type="number" min={1} max={240} value={replayConfig.drsFramesPerSecond || 30} onChange={event => updateReplayConfig({ drsFramesPerSecond: Math.max(1, Math.min(240, Number(event.target.value) || 30)) })} />
        </div>
        <div className="scoring-admin__field">
          <label htmlFor="drs-live-scene">Go Live Scene</label>
          <select id="drs-live-scene" className="scoring-admin__select" value={replayConfig.liveSceneName || CRICKET_LIVE_SCENE} onChange={event => updateReplayConfig({ liveSceneName: event.target.value })}>
            {[...new Set([replayConfig.liveSceneName || CRICKET_LIVE_SCENE, ...availableScenes])].map(scene => <option key={scene} value={scene}>{scene}</option>)}
          </select>
        </div>
        <div className="scoring-admin__field scoring-admin__field--checkbox">
          <label><input type="checkbox" checked={replayConfig.dockReplayOnly || false} onChange={event => updateReplayConfig({ dockReplayOnly: event.target.checked })} />Replay-only OBS dock</label>
        </div>
      </div>
      <p className="scoring-admin__hint">
        Scenes to switch to when showing replays or DRS review. Leave blank to skip scene switch.
      </p>
      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field">
          <label>Replay Scene</label>
          <select className="scoring-admin__select" value={replayConfig.replaySceneName || ''} onChange={e => updateReplayConfig({ replaySceneName: e.target.value || undefined })}>
            <option value="">Select a scene</option>
            {replayConfig.replaySceneName && !availableScenes.includes(replayConfig.replaySceneName) && <option value={replayConfig.replaySceneName}>{replayConfig.replaySceneName} · saved</option>}
            {availableScenes.map(scene => <option key={scene} value={scene}>{scene}</option>)}
          </select>
        </div>
        <div className="scoring-admin__field">
          <label>DRS Review Scene</label>
          <select className="scoring-admin__select" value={replayConfig.drsSceneName || ''} onChange={e => updateReplayConfig({ drsSceneName: e.target.value || undefined })}>
            <option value="">Select a scene</option>
            {replayConfig.drsSceneName && !availableScenes.includes(replayConfig.drsSceneName) && <option value={replayConfig.drsSceneName}>{replayConfig.drsSceneName} · saved</option>}
            {availableScenes.map(scene => <option key={scene} value={scene}>{scene}</option>)}
          </select>
        </div>
      </div>

      </div>
      <div className="obs-ws-subgroup">
      <h3 className="scoring-admin__subsection-title">Innings Break Scene</h3>
      <p className="scoring-admin__hint">
        The OBS dock switches to the Ads scene when the first innings ends, then returns to the selected live scene when the second innings starts. Connect to OBS to load its scene list.
      </p>
      <div className="scoring-admin__actions" style={{ marginBottom: '0.75rem' }}>
        <button className="scoring-admin__btn scoring-admin__btn--secondary" onClick={handleRefreshScenes} disabled={connectionStatus !== 'connected'}>
          ↻ Refresh OBS Scenes ({availableScenes.length})
        </button>
      </div>
      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field">
          <label>Ads Playing scene</label>
          <select className="scoring-admin__select" value={replayConfig.inningsBreakSceneName || ''} onChange={e => updateReplayConfig({ inningsBreakSceneName: e.target.value || undefined })}>
            <option value="">Automatic scene switch off</option>
            {replayConfig.inningsBreakSceneName && !availableScenes.includes(replayConfig.inningsBreakSceneName) && <option value={replayConfig.inningsBreakSceneName}>{replayConfig.inningsBreakSceneName} · saved</option>}
            {availableScenes.map(scene => <option key={scene} value={scene}>{scene}</option>)}
          </select>
        </div>
        <div className="scoring-admin__field">
          <label>Return to scene</label>
          <select className="scoring-admin__select" value={replayConfig.inningsBreakReturnSceneName || ''} onChange={e => updateReplayConfig({ inningsBreakReturnSceneName: e.target.value || undefined })}>
            <option value="">Restore scene active before break</option>
            {replayConfig.inningsBreakReturnSceneName && !availableScenes.includes(replayConfig.inningsBreakReturnSceneName) && <option value={replayConfig.inningsBreakReturnSceneName}>{replayConfig.inningsBreakReturnSceneName} · saved</option>}
            {availableScenes.filter(scene => scene !== replayConfig.inningsBreakSceneName).map(scene => <option key={scene} value={scene}>{scene}</option>)}
          </select>
        </div>
      </div>
      </div>
      </section>

      {/* Auto-replay settings */}
      <section className="obs-ws-group">
      <h3 className="scoring-admin__subsection-title">Replay Buffer &amp; Automatic Replay</h3>
      <HighlightSettings config={replayConfig} onChange={updateReplayConfig} />
      <div className="scoring-admin__form-grid">
        <div className="scoring-admin__field scoring-admin__field--checkbox">
          <label>
            <input
              type="checkbox"
              checked={obsConfig.autoReplay}
              onChange={e => updateOBS({ autoReplay: e.target.checked })}
            />
            Auto-trigger OBS replay buffer save on boundaries &amp; wickets
          </label>
        </div>
        <div className="scoring-admin__field">
          <label>Replay Buffer Duration (seconds)</label>
          <input
            type="number"
            className="scoring-admin__input"
            value={obsConfig.replayDurationSeconds}
            onChange={e => updateOBS({ replayDurationSeconds: Number(e.target.value) })}
            min={5}
            max={120}
          />
        </div>
        <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
          <label>Replay output folder on OBS computer</label>
          <input
            type="text"
            className="scoring-admin__input"
            value={replayConfig.replayDirectory || ''}
            onChange={event => updateReplayConfig({ replayDirectory: event.target.value || undefined })}
            placeholder="C:/Users/YourName/Desktop/Cricket Replays or /Users/YourName/Desktop/Cricket Replays"
          />
          <small className="scoring-admin__hint">
            {currentReplayDirectory ? `Current OBS recording/replay folder: ${currentReplayDirectory}. ` : ''}
            Enter an absolute path from the OBS computer. Match Setup applies it to OBS Replay Buffer and recording output; blank keeps OBS's current folder.
          </small>
        </div>
      </div>
      </section>

      <HighlightIntegrationSettings
        teams={teams}
        baseUrl={baseUrl}
        liveSceneName={replayConfig.liveSceneName}
        onFeedback={onFeedback}
      />

      {/* Replay Source Button Configurator */}
      <section className="obs-ws-group obs-ws-buttons-group">
      <h3 className="scoring-admin__subsection-title" style={{ marginTop: '1.5rem' }}>
        Replay Source Control Buttons
        <span className="scoring-admin__hint" style={{ marginLeft: 8, fontWeight: 400 }}>
          — shown in OBS Control Dock for one-tap control from mobile
        </span>
      </h3>
      <p className="scoring-admin__hint">
        Each button triggers an OBS hotkey. Hotkey names are discovered from your OBS instance
        (including Replay Source plugin controls). Search by action name, plugin, or OBS key ID; custom values are also accepted.
      </p>

      {/* Button list */}
      <div className="obs-btn-config-list">
        {replayConfig.buttons.map((btn, idx) => (
          <div key={btn.id} className={`obs-btn-config-row ${editingButtonIdx === idx ? 'obs-btn-config-row--editing' : ''}`}>
            <div className="obs-btn-config-summary">
              <div className="obs-btn-config-preview" style={{ '--rbtn-color': btn.color } as React.CSSProperties}>
                <span className="obs-btn-config-icon">{btn.icon}</span>
                <span className="obs-btn-config-name">{btn.label || 'Untitled button'}</span>
                {btn.hotkeyName && <span className="obs-btn-config-hotkey">{btn.hotkeyName}</span>}
              </div>
              <div className="obs-btn-config-actions">
              <label className="obs-btn-config-dock-toggle">
                <input type="checkbox" checked={btn.showInDock !== false} onChange={event => updateButton(idx, { showInDock: event.target.checked })} />Dock
              </label>
              <button className="scoring-admin__btn-icon" onClick={() => moveButton(idx, -1)} disabled={idx === 0} title="Move up">↑</button>
              <button className="scoring-admin__btn-icon" onClick={() => moveButton(idx, 1)} disabled={idx === replayConfig.buttons.length - 1} title="Move down">↓</button>
              <button
                className={`scoring-admin__btn-icon ${btn.enabled ? 'active' : ''}`}
                onClick={() => updateButton(idx, { enabled: !btn.enabled })}
                title={btn.enabled ? 'Disable' : 'Enable'}
              >
                {btn.enabled ? '✓' : '○'}
              </button>
              <button className="scoring-admin__btn-icon" onClick={() => setEditingButtonIdx(editingButtonIdx === idx ? null : idx)} title="Edit">✏️</button>
              <button className="scoring-admin__btn-icon scoring-admin__btn-icon--danger" onClick={() => removeButton(idx)} title="Delete">✕</button>
              </div>
            </div>

            {editingButtonIdx === idx && (
              <div className="obs-btn-config-editor">
                <div className="scoring-admin__form-grid">
                  <div className="scoring-admin__field">
                    <label htmlFor={`obs-button-label-${btn.id}`}>Button text</label>
                    <input
                      id={`obs-button-label-${btn.id}`}
                      className="scoring-admin__input"
                      value={btn.label}
                      onChange={e => updateButton(idx, { label: e.target.value })}
                      onFocus={event => {
                        if (btn.label === 'New Replay Button') event.currentTarget.select();
                      }}
                      placeholder="e.g. Play Replay"
                      autoFocus={editingButtonIdx === idx}
                    />
                  </div>
                  <div className="scoring-admin__field">
                    <label>Icon (emoji)</label>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
                      {DEFAULT_BUTTON_ICONS.map(ic => (
                        <button
                          key={ic}
                          className={`obs-icon-chip ${btn.icon === ic ? 'active' : ''}`}
                          onClick={() => updateButton(idx, { icon: ic })}
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                    <input
                      className="scoring-admin__input"
                      value={btn.icon}
                      onChange={e => updateButton(idx, { icon: e.target.value })}
                      placeholder="Paste any emoji"
                      style={{ maxWidth: 80 }}
                    />
                  </div>
                  <div className="scoring-admin__field">
                    <label>Color</label>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
                      {DEFAULT_BUTTON_COLORS.map(c => (
                        <button
                          key={c}
                          className="obs-color-chip"
                          style={{ background: c, outline: btn.color === c ? `2px solid #fff` : 'none' }}
                          onClick={() => updateButton(idx, { color: c })}
                        />
                      ))}
                    </div>
                    <input
                      type="color"
                      value={btn.color}
                      onChange={e => updateButton(idx, { color: e.target.value })}
                    />
                  </div>
                  <div className="scoring-admin__field">
                    <label>Action Type</label>
                    <select
                      className="scoring-admin__input"
                      value={btn.action}
                      onChange={e => updateButton(idx, { action: e.target.value as OBSReplayButton['action'] })}
                    >
                      <option value="hotkey_name">Trigger OBS Hotkey by Name (Replay Source)</option>
                      <option value="hotkey_sequence">Trigger by Key Sequence (simulate keypress)</option>
                      <option value="scene_switch">Switch Scene</option>
                      <option value="drs_review">Capture DRS Review</option>
                      <option value="replay_buffer_save">Save Replay Buffer</option>
                      <option value="super_movement_save">Save Super Movement</option>
                      <option value="replay_buffer_start">Start Replay Buffer</option>
                      <option value="replay_buffer_stop">Stop Replay Buffer</option>
                      <option value="media_input_action">Control Media Source</option>
                      <option value="media_input_seek">Seek Media Source</option>
                      <option value="series">Series (run multiple steps with delays)</option>
                    </select>
                  </div>

                  <div className="scoring-admin__field">
                    <label htmlFor={`dock-view-${btn.id}`}>Dock View</label>
                    <select id={`dock-view-${btn.id}`} className="scoring-admin__select" value={btn.dockView || (btn.id.startsWith('cricket-preset-drs-') ? 'drs' : 'main')} onChange={event => updateButton(idx, { dockView: event.target.value as 'main' | 'drs' })}>
                      <option value="main">Main Replay Controls</option><option value="drs">DRS Review Controls</option>
                    </select>
                  </div>

                  {btn.action === 'hotkey_name' && (
                    <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                      <label>OBS hotkey</label>
                      <OBSSearchablePicker
                        value={btn.hotkeyName || ''}
                        groups={searchableHotkeyGroups}
                        onChange={hotkeyName => updateButton(idx, { hotkeyName })}
                        placeholder={availableHotkeys.length ? 'Search by action, plugin, or exact hotkey…' : 'Connect and discover hotkeys, or enter a custom value…'}
                        ariaLabel={`Search OBS hotkeys for ${btn.label || 'button'}`}
                      />
                      <small className="scoring-admin__hint">Connect to OBS and use Discover Hotkeys to load available actions. Press Enter or choose “Use custom value” for a manual hotkey name.</small>
                    </div>
                  )}

                  {btn.action === 'hotkey_sequence' && (
                    <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                      <label>OBS key sequence</label>
                      <OBSKeySequenceField value={btn.keySequence} onChange={keySequence => updateButton(idx, { keySequence })} />
                    </div>
                  )}

                  {btn.action === 'scene_switch' && (
                    <div className="scoring-admin__field">
                      <label>OBS Scene</label>
                      <select
                        className="scoring-admin__input"
                        value={btn.sceneName || ''}
                        onChange={e => updateButton(idx, { sceneName: e.target.value || undefined })}
                      >
                        <option value="">Select a scene</option>
                        {btn.sceneName && !availableScenes.includes(btn.sceneName) && <option value={btn.sceneName}>{btn.sceneName} · saved</option>}
                        {availableScenes.map(scene => <option key={scene} value={scene}>{scene}</option>)}
                      </select>
                    </div>
                  )}

                  {(btn.action === 'media_input_action' || btn.action === 'media_input_seek' || btn.action === 'drs_review') && (
                    <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                      <label>OBS media source</label>
                      <select className="scoring-admin__select" value={btn.inputName || ''} onChange={event => updateButton(idx, { inputName: event.target.value || undefined })}>
                        <option value="">Select a media source</option>
                        {[...new Set([btn.inputName, replayConfig.drsMediaInputName || CRICKET_DRS_MEDIA_INPUT, ...(replayConfig.instantReplaySourceNames || ['Cricket Replay Media'])].filter((name): name is string => !!name))].map(inputName => <option key={inputName} value={inputName}>{inputName}</option>)}
                      </select>
                      <label>Media action</label>
                      <select className="scoring-admin__select" value={btn.mediaAction || 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE'} onChange={event => updateButton(idx, { mediaAction: event.target.value as OBSReplayButton['mediaAction'] })}>
                        <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY">Play</option>
                        <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE">Pause</option>
                        <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART">Restart</option>
                        <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP">Stop</option>
                      </select>
                      {btn.action === 'media_input_seek' && <label>Seek Offset (milliseconds)<input type="number" className="scoring-admin__input" value={btn.mediaCursorOffset || 0} onChange={event => updateButton(idx, { mediaCursorOffset: Number(event.target.value) || 0 })} /></label>}
                    </div>
                  )}

                  {btn.action === 'series' && (
                    <div className="scoring-admin__field" style={{ gridColumn: '1 / -1' }}>
                      <label>Series Steps</label>
                      <small className="scoring-admin__hint">
                        Steps run top to bottom. Each step waits its delay first, so a replay can be
                        &ldquo;switch scene → wait 500ms → play replay → wait 8s → back to live&rdquo;.
                      </small>

                      {(btn.series || []).map((step, stepIdx) => (
                        <div key={step.id} className="obs-series-step">
                          <span className="obs-series-step__index">{stepIdx + 1}</span>

                          <input
                            className="scoring-admin__input obs-series-step__delay"
                            type="number"
                            min={0}
                            step={100}
                            value={step.delayMs}
                            onChange={e => updateSeriesStep(idx, stepIdx, { delayMs: Number(e.target.value) })}
                            placeholder="Delay ms"
                            title="Delay in milliseconds before this step"
                          />

                          <select
                            className="scoring-admin__input obs-series-step__action"
                            value={step.action}
                            onChange={e => updateSeriesStep(idx, stepIdx, {
                              action: e.target.value as OBSButtonSeriesStep['action'],
                            })}
                          >
                            <option value="hotkey_name">Hotkey by Name</option>
                            <option value="hotkey_sequence">Key Sequence</option>
                            <option value="scene_switch">Switch Scene</option>
                            <option value="replay_buffer_save">Save Replay Buffer</option>
                            <option value="super_movement_save">Save Super Movement</option>
                            <option value="replay_buffer_start">Start Replay Buffer</option>
                            <option value="replay_buffer_stop">Stop Replay Buffer</option>
                            <option value="media_input_action">Control Media Source</option>
                          </select>

                          {step.action === 'hotkey_name' && (
                            <OBSSearchablePicker
                              className="obs-series-step__value"
                              value={step.hotkeyName || ''}
                              groups={searchableHotkeyGroups}
                              onChange={hotkeyName => updateSeriesStep(idx, stepIdx, { hotkeyName })}
                              placeholder="Search OBS hotkeys…"
                              ariaLabel={`Search OBS hotkeys for step ${stepIdx + 1}`}
                            />
                          )}

                          {step.action === 'scene_switch' && (
                            <select
                              className="scoring-admin__input obs-series-step__value"
                              value={step.sceneName || ''}
                              onChange={e => updateSeriesStep(idx, stepIdx, { sceneName: e.target.value || undefined })}
                            >
                              <option value="">Select scene</option>
                              {step.sceneName && !availableScenes.includes(step.sceneName) && <option value={step.sceneName}>{step.sceneName} · saved</option>}
                              {availableScenes.map(scene => <option key={scene} value={scene}>{scene}</option>)}
                            </select>
                          )}

                          {step.action === 'media_input_action' && (
                            <div className="obs-series-step__value obs-series-step__media-action">
                              <select className="scoring-admin__select" value={step.inputName || ''} onChange={event => updateSeriesStep(idx, stepIdx, { inputName: event.target.value || undefined })}>
                                <option value="">Select media source</option>
                                {(replayConfig.instantReplaySourceNames || ['Cricket Replay Media']).map(inputName => <option key={inputName} value={inputName}>{inputName}</option>)}
                              </select>
                              <select className="scoring-admin__select" value={step.mediaAction || 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE'} onChange={event => updateSeriesStep(idx, stepIdx, { mediaAction: event.target.value as OBSButtonSeriesStep['mediaAction'] })}>
                                <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE">Pause</option>
                                <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART">Restart</option>
                                <option value="OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP">Stop</option>
                              </select>
                            </div>
                          )}

                          {step.action === 'hotkey_sequence' && (
                            <OBSKeySequenceField
                              compact
                              value={step.keySequence}
                              onChange={keySequence => updateSeriesStep(idx, stepIdx, { keySequence })}
                            />
                          )}

                          <div className="obs-series-step__actions">
                            <button className="scoring-admin__btn scoring-admin__btn--sm" onClick={() => moveSeriesStep(idx, stepIdx, -1)} disabled={stepIdx === 0}>↑</button>
                            <button className="scoring-admin__btn scoring-admin__btn--sm" onClick={() => moveSeriesStep(idx, stepIdx, 1)} disabled={stepIdx === (btn.series?.length || 0) - 1}>↓</button>
                            <button className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" onClick={() => removeSeriesStep(idx, stepIdx)}>✕</button>
                          </div>
                        </div>
                      ))}

                      <button
                        className="scoring-admin__btn scoring-admin__btn--secondary scoring-admin__btn--sm"
                        onClick={() => addSeriesStep(idx)}
                        style={{ marginTop: '0.5rem' }}
                      >
                        + Add Step
                      </button>

                      {(btn.series?.length || 0) === 0 && (
                        <small className="scoring-admin__hint">No steps yet — add at least one step for this series to run.</small>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}

        {replayConfig.buttons.length === 0 && (
          <div className="scoring-admin__hint" style={{ padding: '1rem 0', textAlign: 'center' }}>
            No buttons configured. Click <strong>+ Add Button</strong> to create your first replay control button.
          </div>
        )}
      </div>

      <button
        className="scoring-admin__btn scoring-admin__btn--secondary"
        onClick={addButton}
      >
        <IoAdd size={16} /> Add replay button
      </button>

      </section>

      <div className="scoring-admin__actions obs-ws-bottom-save">
        <button type="button" className="scoring-admin__btn scoring-admin__btn--secondary" onClick={handleSave} disabled={saving} aria-busy={saving || undefined}>
          <IoSave size={16} /> {saving ? 'Saving…' : 'Save OBS Settings'}
        </button>
        <p className="scoring-admin__hint">Saves connection, replay, scene and broadcast settings on this page. Highlight storage and interruption settings have their own <strong>Save highlight settings</strong> button.</p>
      </div>
    </div>
  );
}
