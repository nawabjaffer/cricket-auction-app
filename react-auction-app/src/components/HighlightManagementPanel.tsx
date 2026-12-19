import { useEffect, useMemo, useState } from 'react';
import type { FranchiseIntroAnimation, HelperCloudStatus, HighlightManagementConfig, InterruptionPlaylistKind } from '../types/highlights';
import type { HighlightCapture, MatchSetup } from '../types/scoring';
import { DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG, GOOGLE_STORAGE_ENDPOINT, normalizeHighlightConfig, validateHighlightConfig } from '../services/highlights/highlightConfig';
import { CloudCredentialService, INSECURE_CHANNEL_MESSAGE } from '../services/highlights/cloudCredentials';
import { HighlightRepository } from '../services/highlights/highlightRepository';
import { getPlaylistStrategy } from '../services/highlights/playlistStrategies';
import { cloudConnection } from '../services/highlights/storageProviders';
import { cloudUploadProblem } from '../services/highlights/uploadStatusSync';
import { obsService } from '../services/obsService';
import { uploadFileToStorage } from '../services/firebaseStorageService';
import { obsReplaySourceService } from '../services/scoring/obsReplaySourceService';
import { realtimeSync } from '../services/realtimeSync';
import { tenantPath } from '../services/tenantPath';
import { useHighlightManagementConfig } from '../hooks/useHighlightManagementConfig';
import './HighlightManagementPanel.css';

interface TeamOption { id: string; name: string; logoUrl?: string; primaryColor?: string }

const INTERRUPTION_PLAYLISTS: InterruptionPlaylistKind[] = ['match', 'best_catches', 'best_spells', 'best_fielding'];
const ANIMATIONS: FranchiseIntroAnimation[] = ['zoom', 'spin', 'pulse', 'sweep'];

function repository(): HighlightRepository {
  const db = realtimeSync.getDatabase();
  if (!db) throw new Error('Scoring database is not connected.');
  return new HighlightRepository(db, tenantPath('scoring'));
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export const HIGHLIGHT_SETTINGS_SECTION_ID = 'obs-highlight-settings';

/**
 * App-to-OBS highlight integration settings: storage location, cloud endpoint and API keys, OBS playback mode,
 * interruption scene and franchise intros. Rendered in Scoring Admin → OBS Settings.
 */
export function HighlightIntegrationSettings({ teams, baseUrl, liveSceneName, onFeedback }: {
  teams: TeamOption[];
  baseUrl: string;
  liveSceneName?: string;
  onFeedback: (message: string) => void;
}) {
  const saved = useHighlightManagementConfig();
  const [draft, setDraft] = useState<HighlightManagementConfig>(DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (saved) setDraft(saved); }, [saved]);
  const errors = validateHighlightConfig(draft, liveSceneName);
  const dirty = !!saved && JSON.stringify(saved) !== JSON.stringify(draft);
  const update = (change: (config: HighlightManagementConfig) => HighlightManagementConfig) => setDraft(current => change(structuredClone(current)));

  const save = async () => {
    setSaving(true);
    try {
      await repository().saveConfig(normalizeHighlightConfig(draft));
      onFeedback('Highlight settings saved. Run OBS Match Setup to apply scene changes.');
    } catch (error) { onFeedback(`Could not save highlight settings: ${message(error)}`); }
    finally { setSaving(false); }
  };

  return <section id={HIGHLIGHT_SETTINGS_SECTION_ID} className="obs-ws-group hms">
    <h3 className="scoring-admin__subsection-title">Highlights storage, cloud sync and interruption scene</h3>
    <p className="scoring-admin__hint">
      Where the OBS helper keeps captured clips, the cloud endpoint and API keys it uses, how OBS plays clips (local, auto-synced
      cache or remote stream), and the rain/interruption scene with franchise intros and live marquee. These settings are saved
      separately with <strong>Save highlight settings</strong>.
    </p>
    <StorageSettings draft={draft} update={update} />
    <InterruptionSettings draft={draft} update={update} baseUrl={baseUrl} />
    <FranchiseIntroSettings draft={draft} update={update} teams={teams} onFeedback={onFeedback} />
    {errors.length > 0 && <ul className="hms__errors" role="alert">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
    <div className="scoring-admin__form-actions">
      <button type="button" className="scoring-admin__btn scoring-admin__btn--primary" disabled={saving || !dirty || errors.length > 0} onClick={() => void save()}>
        {saving ? 'Saving…' : 'Save highlight settings'}
      </button>
      <button type="button" className="scoring-admin__btn scoring-admin__btn--secondary" disabled={!dirty || saving} onClick={() => saved && setDraft(saved)}>Discard changes</button>
    </div>
  </section>;
}

/** Highlights tab: the clip library. Configuration lives in OBS Settings ({@link HighlightIntegrationSettings}). */
export function HighlightManagementPanel({ matches, onFeedback, onOpenSettings }: {
  matches: MatchSetup[];
  onFeedback: (message: string) => void;
  onOpenSettings: () => void;
}) {
  const config = useHighlightManagementConfig() || DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG;
  return <section className="scoring-admin__section hms">
    <div className="scoring-admin__section-header"><h2>Highlights Management System</h2></div>
    <p className="scoring-admin__hint">
      Every boundary, wicket and tagged fielding moment is captured by the OBS helper into a local library and, when enabled,
      uploaded to private cloud storage. Storage, API keys, OBS playback mode, the interruption scene and franchise intros are
      configured in <strong>OBS Settings</strong>.
    </p>
    <div className="scoring-admin__form-actions">
      <button type="button" className="scoring-admin__btn scoring-admin__btn--secondary" onClick={onOpenSettings}>Open highlight settings in OBS Settings</button>
    </div>
    <HighlightLibrary matches={matches} config={config} onFeedback={onFeedback} />
  </section>;
}

type SectionProps = { draft: HighlightManagementConfig; update: (change: (config: HighlightManagementConfig) => HighlightManagementConfig) => void };

type StorageLocation = 'local' | 'cloud' | 'both';
const ENDPOINT_PRESETS = [
  { label: 'Google Cloud Storage', value: GOOGLE_STORAGE_ENDPOINT },
  { label: 'AWS S3 (replace region)', value: 'https://s3.us-east-1.amazonaws.com' },
  { label: 'Cloudflare R2 (replace account ID)', value: 'https://ACCOUNT_ID.r2.cloudflarestorage.com' },
];

function StorageSettings({ draft, update }: SectionProps) {
  const { local, cloud } = draft.storage;
  const remoteOnly = cloud.enabled && cloud.playback === 'remote';
  const location: StorageLocation = !cloud.enabled ? 'local' : local.enabled && !remoteOnly ? 'both' : 'cloud';
  const setLocation = (value: StorageLocation) => update(c => {
    c.storage.cloud.enabled = value !== 'local';
    c.storage.local.enabled = value !== 'cloud';
    return c;
  });
  return <div className="scoring-admin__form-card">
    <h3 className="scoring-admin__subsection-title">Storage</h3>
    <div className="scoring-admin__form-grid">
      <label className="scoring-admin__field">Storage location
        <select className="scoring-admin__input" value={location} onChange={e => setLocation(e.target.value as StorageLocation)}>
          <option value="local">Local only (OBS computer library)</option>
          <option value="both">Local library + cloud archive</option>
          <option value="cloud">Cloud only (local copy removed after upload)</option>
        </select>
      </label>
      <label className="scoring-admin__field">Local library folder (optional, absolute path on the OBS computer)
        <input className="scoring-admin__input" value={local.libraryDirectory || ''} placeholder="Defaults to <replay folder>/../Highlight Library"
          onChange={e => update(c => { c.storage.local.libraryDirectory = e.target.value; return c; })} />
      </label>
      {cloud.enabled && <>
        <label className="scoring-admin__field">Credential type
          <select className="scoring-admin__input" value={cloud.provider} onChange={e => {
            const provider = e.target.value;
            if (provider === 'google-service-account' || provider === 'hmac') update(c => { c.storage.cloud.provider = provider; return c; });
          }}>
            <option value="google-service-account">Google service account (JSON key)</option>
            <option value="hmac">API access key + secret (S3-compatible: GCS HMAC, AWS S3, R2, MinIO)</option>
          </select>
        </label>
        <label className="scoring-admin__field">Cloud endpoint (https)
          <input className="scoring-admin__input" list="hms-endpoint-presets" value={cloud.endpoint} placeholder={GOOGLE_STORAGE_ENDPOINT}
            onChange={e => update(c => { c.storage.cloud.endpoint = e.target.value.trim(); return c; })} />
          <datalist id="hms-endpoint-presets">
            {ENDPOINT_PRESETS.map(preset => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
          </datalist>
        </label>
        <label className="scoring-admin__field">Bucket
          <input className="scoring-admin__input" value={cloud.bucket} onChange={e => update(c => { c.storage.cloud.bucket = e.target.value; return c; })} />
        </label>
        {cloud.provider === 'hmac' && <label className="scoring-admin__field">Region (SigV4; "auto" for Google Storage and R2)
          <input className="scoring-admin__input" value={cloud.region} maxLength={32}
            onChange={e => update(c => { c.storage.cloud.region = e.target.value.trim().toLowerCase(); return c; })} />
        </label>}
        <label className="scoring-admin__field">OBS credential profile
          <input className="scoring-admin__input" value={cloud.credentialProfile} maxLength={64}
            onChange={e => update(c => { c.storage.cloud.credentialProfile = e.target.value; return c; })} />
        </label>
        <label className="scoring-admin__field">Cloud playback in OBS
          <select className="scoring-admin__input" value={cloud.playback} onChange={e => {
            const mode = e.target.value;
            if (mode === 'prefer-local' || mode === 'sync' || mode === 'remote') update(c => { c.storage.cloud.playback = mode; return c; });
          }}>
            <option value="prefer-local">Prefer local recording, stream if missing</option>
            <option value="sync">Auto-sync: download cloud clips to the OBS library and play from disk</option>
            <option value="remote">Remote only: stream from the cloud in chunks inside OBS (no download)</option>
          </select>
        </label>
        <label className="scoring-admin__field">Folder prefix (always under highlights/)
          <input className="scoring-admin__input" value={cloud.pathPrefix} onChange={e => update(c => { c.storage.cloud.pathPrefix = e.target.value; return c; })} />
        </label>
        <label className="scoring-admin__field">Cloud retention (days, 0 keeps forever)
          <input className="scoring-admin__input" type="number" min={0} max={3650} value={cloud.retentionDays}
            onChange={e => update(c => { c.storage.cloud.retentionDays = Number(e.target.value); return c; })} />
        </label>
      </>}
    </div>
    {cloud.enabled && <CloudCredentialSettings cloud={cloud} />}
    <p className="scoring-admin__hint">
      Auto-sync downloads missing clips for the selected match into Cloud Cache under the OBS library while the Control Dock is open,
      so playback is instant. Remote only ignores local copies and OBS streams each clip from a short-lived signed URL; new
      captures keep their staging copy until the upload succeeds.
    </p>
  </div>;
}

/** Sends API keys straight to the OBS computer over OBS WebSocket. Secrets are never saved in this page or the database. */
function CloudCredentialSettings({ cloud }: { cloud: HighlightManagementConfig['storage']['cloud'] }) {
  const service = useMemo(() => new CloudCredentialService(obsService), []);
  const [connected, setConnected] = useState(obsService.isConnected());
  const [status, setStatus] = useState<HelperCloudStatus>();
  const [serviceAccountJson, setServiceAccountJson] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    const unsubscribe = obsService.onConnectionChange(state => setConnected(state === 'connected'));
    return () => { unsubscribe(); };
  }, []);
  useEffect(() => {
    if (!connected) { setStatus(undefined); return; }
    service.status().then(setStatus).catch(() => setStatus(undefined));
  }, [connected, service]);
  const secure = connected && service.canSendSecrets();
  const problem = status ? cloudUploadProblem({ cloudUpload: status }, cloudConnection(cloud)) : '';
  const clearSecrets = () => { setServiceAccountJson(''); setAccessKeyId(''); setSecretAccessKey(''); };
  const run = async (action: () => Promise<HelperCloudStatus>, done: string) => {
    setBusy(true);
    setFeedback('');
    try {
      setStatus(await action());
      clearSecrets();
      setFeedback(done);
    } catch (error) { setFeedback(message(error)); }
    finally { setBusy(false); }
  };
  const install = () => run(() => service.install(cloud, cloud.provider === 'hmac'
    ? { provider: 'hmac', accessKeyId, secretAccessKey }
    : { provider: 'google-service-account', serviceAccountJson }), 'Credentials installed on the OBS computer. Save settings so captures use the same bucket and profile.');
  const loadKeyFile = async (file?: File) => { if (file) setServiceAccountJson(await file.text()); };
  const hasSecret = cloud.provider === 'hmac' ? !!(accessKeyId && secretAccessKey) : !!serviceAccountJson;

  return <div className="hms__credentials">
    <h4 className="scoring-admin__subsection-title">Cloud credentials (API keys)</h4>
    <p className="hms__credential-status" role="status">
      {!connected ? 'OBS is not connected. Connect on the OBS WebSocket tab to install or check credentials.'
        : !status ? 'Checking the OBS helper…'
          : status.ready ? `Installed on OBS: ${status.provider === 'hmac' ? 'access key' : 'service account'} ${status.identity || ''} · `
            + `${status.endpoint || GOOGLE_STORAGE_ENDPOINT} · bucket ${status.bucket} · profile ${status.profile || 'default'} · fingerprint ${status.fingerprint || '—'}`
            + `${status.source === 'script' ? ' (from OBS Tools > Scripts)' : ''}`
            : `Not authorized: ${status.error}`}
    </p>
    {problem && status?.ready && <p className="hms__errors" role="alert">{problem}</p>}
    {connected && !secure && <p className="hms__errors" role="alert">{INSECURE_CHANNEL_MESSAGE}</p>}
    <div className="scoring-admin__form-grid">
      {cloud.provider === 'hmac' ? <>
        <label className="scoring-admin__field">Access key ID
          <input className="scoring-admin__input" value={accessKeyId} autoComplete="off" spellCheck={false} onChange={e => setAccessKeyId(e.target.value)} />
        </label>
        <label className="scoring-admin__field">Secret access key
          <input className="scoring-admin__input" type="password" value={secretAccessKey} autoComplete="new-password" onChange={e => setSecretAccessKey(e.target.value)} />
        </label>
      </> : <>
        <label className="scoring-admin__field">Service-account key file (.json)
          <input className="scoring-admin__input" type="file" accept="application/json,.json" onChange={e => { void loadKeyFile(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        <label className="scoring-admin__field">…or paste the JSON key
          <textarea className="scoring-admin__input hms__secret" rows={3} value={serviceAccountJson} autoComplete="off" spellCheck={false}
            placeholder='{"type": "service_account", ...}' onChange={e => setServiceAccountJson(e.target.value)} />
        </label>
      </>}
    </div>
    <div className="scoring-admin__form-actions">
      <button type="button" className="scoring-admin__btn scoring-admin__btn--primary" disabled={busy || !secure || !hasSecret} onClick={() => void install()}>
        {busy ? 'Working…' : 'Install on OBS computer'}
      </button>
      <button type="button" className="scoring-admin__btn scoring-admin__btn--secondary" disabled={busy || !connected || status?.source !== 'admin'}
        onClick={() => void run(() => service.remove(cloud.credentialProfile), 'Credentials removed from the OBS computer.')}>
        Remove from OBS
      </button>
      <button type="button" className="scoring-admin__btn scoring-admin__btn--secondary" disabled={busy || !connected}
        onClick={() => void service.status().then(setStatus).catch(error => setFeedback(message(error)))}>
        Refresh status
      </button>
    </div>
    {feedback && <p className="scoring-admin__hint" role="status">{feedback}</p>}
    <p className="scoring-admin__hint">
      Keys go directly from this browser to the OBS helper over the OBS WebSocket and are stored only in the OBS settings
      folder (cricket-hms/credentials, owner-only file). They are never saved in this page, the database or Firebase Storage;
      only the fingerprint above is shown afterwards.
    </p>
  </div>;
}

function InterruptionSettings({ draft, update, baseUrl }: SectionProps & { baseUrl: string }) {
  const interruption = draft.interruption;
  const setNumber = (key: 'introSeconds' | 'segmentSeconds' | 'bestSpellWickets' | 'marqueeSpeedSeconds') => (value: string) =>
    update(c => { c.interruption[key] = Number(value); return c; });
  return <div className="scoring-admin__form-card">
    <h3 className="scoring-admin__subsection-title">Rain and interruption broadcast</h3>
    <div className="scoring-admin__form-grid">
      <label className="scoring-admin__field">OBS scene
        <input className="scoring-admin__input" value={interruption.sceneName} onChange={e => update(c => { c.interruption.sceneName = e.target.value; return c; })} />
      </label>
      <label className="scoring-admin__field scoring-admin__field--checkbox">
        <input type="checkbox" checked={interruption.autoStart} onChange={e => update(c => { c.interruption.autoStart = e.target.checked; return c; })} />
        Start automatically when a match is delayed, postponed or abandoned; return live on resume
      </label>
      <fieldset className="scoring-admin__field">
        <legend>Package playlists (in order)</legend>
        {INTERRUPTION_PLAYLISTS.map(kind => <label key={kind} className="scoring-admin__toggle-label">
          <input type="checkbox" checked={interruption.playlists.includes(kind)} onChange={e => update(c => {
            c.interruption.playlists = e.target.checked ? [...c.interruption.playlists, kind] : c.interruption.playlists.filter(item => item !== kind);
            return c;
          })} /> {getPlaylistStrategy(kind).label}
        </label>)}
      </fieldset>
      <label className="scoring-admin__field scoring-admin__field--checkbox">
        <input type="checkbox" checked={interruption.loop} onChange={e => update(c => { c.interruption.loop = e.target.checked; return c; })} />
        Loop the package until play resumes
      </label>
      <label className="scoring-admin__field">Animated logo screen (seconds)
        <input className="scoring-admin__input" type="number" min={0} max={60} value={interruption.introSeconds} onChange={e => setNumber('introSeconds')(e.target.value)} />
      </label>
      <label className="scoring-admin__field">Seconds per clip (0 = full clip)
        <input className="scoring-admin__input" type="number" min={0} max={60} value={interruption.segmentSeconds} onChange={e => setNumber('segmentSeconds')(e.target.value)} />
      </label>
      <label className="scoring-admin__field">Best spell wickets
        <input className="scoring-admin__input" type="number" min={1} max={10} value={interruption.bestSpellWickets} onChange={e => setNumber('bestSpellWickets')(e.target.value)} />
      </label>
      <label className="scoring-admin__field scoring-admin__field--checkbox">
        <input type="checkbox" checked={interruption.marqueeEnabled} onChange={e => update(c => { c.interruption.marqueeEnabled = e.target.checked; return c; })} />
        Show the live match marquee
      </label>
      <label className="scoring-admin__field">Marquee message
        <input className="scoring-admin__input" value={interruption.marqueeMessage} onChange={e => update(c => { c.interruption.marqueeMessage = e.target.value; return c; })} />
      </label>
      <label className="scoring-admin__field">Marquee loop (seconds)
        <input className="scoring-admin__input" type="number" min={8} max={120} value={interruption.marqueeSpeedSeconds} onChange={e => setNumber('marqueeSpeedSeconds')(e.target.value)} />
      </label>
    </div>
    <p className="scoring-admin__hint">
      OBS browser source: <code>{`${baseUrl}/cricket/scorer/obs-interruption`}</code>. Match Setup adds it to the interruption scene automatically.
    </p>
  </div>;
}

function FranchiseIntroSettings({ draft, update, teams, onFeedback }: SectionProps & { teams: TeamOption[]; onFeedback: (message: string) => void }) {
  const [uploading, setUploading] = useState('');
  const upload = async (team: TeamOption, field: 'videoUrl' | 'logoUrl', file?: File) => {
    if (!file) return;
    setUploading(`${team.id}:${field}`);
    try {
      const url = await uploadFileToStorage(file, `${tenantPath('scoring')}/highlights/intros/${team.id}-${field === 'videoUrl' ? 'video' : 'logo'}-${Date.now()}`);
      update(c => { c.franchiseIntros[team.id] = { ...(c.franchiseIntros[team.id] || { teamId: team.id, animation: 'zoom' }), teamName: team.name, [field]: url }; return c; });
      onFeedback(`${team.name} intro ${field === 'videoUrl' ? 'video' : 'logo'} uploaded. Save to apply.`);
    } catch (error) { onFeedback(`Upload failed: ${message(error)}`); }
    finally { setUploading(''); }
  };
  const setField = (team: TeamOption, field: 'animation' | 'videoUrl' | 'logoUrl' | 'primaryColor' | 'secondaryColor', value: string) =>
    update(c => { c.franchiseIntros[team.id] = { ...(c.franchiseIntros[team.id] || { teamId: team.id, animation: 'zoom' }), teamName: team.name, [field]: value }; return c; });
  return <div className="scoring-admin__form-card">
    <h3 className="scoring-admin__subsection-title">Franchise intro screens</h3>
    <p className="scoring-admin__hint">The batting side's intro opens the package. Without a video, the animated logo screen plays for the configured seconds.</p>
    {teams.length === 0 && <p className="scoring-admin__sync-empty">No teams found. Add teams in the auction or match setup first.</p>}
    <div className="hms__intros">
      {teams.map(team => {
        const intro = draft.franchiseIntros[team.id];
        const logo = intro?.logoUrl || team.logoUrl;
        return <div key={team.id} className="hms__intro" style={{ ['--hms-primary' as string]: intro?.primaryColor || team.primaryColor || '#0f172a' }}>
          <div className={`hms__intro-preview hms__intro-preview--${intro?.animation || 'zoom'}`}>{logo ? <img src={logo} alt="" /> : <span>{team.name.slice(0, 2)}</span>}</div>
          <strong>{team.name}</strong>
          <label className="scoring-admin__field">Animation
            <select className="scoring-admin__select" value={intro?.animation || 'zoom'} onChange={e => setField(team, 'animation', e.target.value)}>
              {ANIMATIONS.map(animation => <option key={animation} value={animation}>{animation}</option>)}
            </select>
          </label>
          <label className="scoring-admin__field">Primary colour <input type="color" value={intro?.primaryColor || team.primaryColor || '#0f172a'} onChange={e => setField(team, 'primaryColor', e.target.value)} /></label>
          <label className="scoring-admin__field">Accent colour <input type="color" value={intro?.secondaryColor || '#facc15'} onChange={e => setField(team, 'secondaryColor', e.target.value)} /></label>
          <label className="scoring-admin__field">Intro video URL (https)
            <input className="scoring-admin__input" value={intro?.videoUrl || ''} onChange={e => setField(team, 'videoUrl', e.target.value)} />
          </label>
          <label className="scoring-admin__field">Upload intro video
            <input type="file" accept="video/mp4,video/webm,video/quicktime" disabled={!!uploading} onChange={e => void upload(team, 'videoUrl', e.target.files?.[0])} />
          </label>
          <label className="scoring-admin__field">Upload logo override
            <input type="file" accept="image/*" disabled={!!uploading} onChange={e => void upload(team, 'logoUrl', e.target.files?.[0])} />
          </label>
          {uploading.startsWith(`${team.id}:`) && <span role="status">Uploading…</span>}
        </div>;
      })}
    </div>
  </div>;
}

const STATUS_LABEL: Record<string, string> = { saved: 'Saved', queued: 'Queued', uploading: 'Uploading', uploaded: 'Uploaded', error: 'Error', expired: 'Expired', deleted: 'Deleted' };

function HighlightLibrary({ matches, config, onFeedback }: { matches: MatchSetup[]; config: HighlightManagementConfig; onFeedback: (message: string) => void }) {
  const [matchId, setMatchId] = useState('');
  const [loaded, setLoaded] = useState<{ matchId: string; captures: HighlightCapture[] }>({ matchId: '', captures: [] });
  const captures = loaded.matchId === matchId ? loaded.captures : [];
  const [busy, setBusy] = useState(false);
  const selectable = useMemo(() => matches.filter(match => match.status !== 'scheduled' || match.interruption), [matches]);
  useEffect(() => {
    if (!matchId) return;
    try {
      return repository().subscribeCaptures(matchId, list => setLoaded({ matchId, captures: list.sort((a, b) => b.timestamp - a.timestamp) }),
        error => onFeedback(`Could not load highlights: ${error.message}`));
    } catch (error) { onFeedback(message(error)); }
  }, [matchId, onFeedback]);
  const act = async (label: string, action: () => Promise<string>) => {
    setBusy(true);
    try { onFeedback(await action()); }
    catch (error) { onFeedback(`${label} failed: ${message(error)}`); }
    finally { setBusy(false); }
  };
  const relay = (buttonId: string, done: string) => act(done, async () => {
    const result = await obsReplaySourceService.executeRelayCommand(matchId, buttonId);
    if (!result.success) throw new Error(result.error || 'OBS dock did not complete the action.');
    return done;
  });
  return <div className="scoring-admin__form-card">
    <h3 className="scoring-admin__subsection-title">Highlight library</h3>
    <label className="scoring-admin__field">Match
      <select className="scoring-admin__select" value={matchId} onChange={e => setMatchId(e.target.value)}>
        <option value="">Select a match</option>
        {selectable.map(match => <option key={match.id} value={match.id}>{match.teamA.name} vs {match.teamB.name} · {match.status}</option>)}
      </select>
    </label>
    {matchId && <>
      <div className="scoring-admin__actions">
        <button type="button" className="scoring-admin__btn scoring-admin__btn--sm" disabled={busy} onClick={() => void relay('__interruption_start__', 'Interruption highlights started on OBS.')}>Start interruption highlights</button>
        <button type="button" className="scoring-admin__btn scoring-admin__btn--sm" disabled={busy} onClick={() => void relay('__interruption_stop__', 'Returned to Live.')}>Stop interruption highlights</button>
        <button type="button" className="scoring-admin__btn scoring-admin__btn--sm" disabled={busy || !config.storage.cloud.enabled} onClick={() => void relay('__highlight_sync__', 'Cloud uploads queued on the OBS computer.')}>Retry cloud uploads</button>
        <button type="button" className="scoring-admin__btn scoring-admin__btn--sm scoring-admin__btn--danger" disabled={busy || !config.storage.cloud.enabled || !config.storage.cloud.retentionDays}
          onClick={() => void relay('__highlight_retention__', 'Expired cloud clips removed by the OBS computer.')}>
          Apply cloud retention
        </button>
      </div>
      <p className="scoring-admin__hint">Start, stop, retry and retention actions run on the connected OBS Control Dock and its OBS computer.</p>
      {captures.length === 0 ? <p className="scoring-admin__sync-empty">No captured highlights for this match yet.</p> :
        <table className="hms__table">
          <thead><tr><th>Time</th><th>Inn</th><th>Moment</th><th>Player</th><th>Capture</th><th>Local</th><th>Google Storage</th></tr></thead>
          <tbody>{captures.map(capture => <tr key={capture.id}>
            <td>{new Date(capture.timestamp).toLocaleTimeString()}</td>
            <td>{capture.innings}</td>
            <td>{capture.type}{capture.brilliantCatch ? ' · best catch' : ''}{capture.brilliantFielding ? ' · best fielding' : ''}</td>
            <td>{capture.playerName}</td>
            <td><span className={`hms__status hms__status--${capture.status}`} title={capture.error}>{capture.status}</span></td>
            <td><span className={`hms__status hms__status--${capture.storage?.local?.status || 'none'}`}>{STATUS_LABEL[capture.storage?.local?.status || ''] || '—'}</span></td>
            <td>
              <span className={`hms__status hms__status--${capture.storage?.cloud?.status || 'none'}`}
                title={capture.storage?.cloud?.error || capture.storage?.cloud?.path}>{STATUS_LABEL[capture.storage?.cloud?.status || ''] || '—'}</span>
            </td>
          </tr>)}</tbody>
        </table>}
    </>}
  </div>;
}
