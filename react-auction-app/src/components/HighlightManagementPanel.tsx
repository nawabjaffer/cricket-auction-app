import { useCallback, useEffect, useId, useMemo, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import type { FranchiseIntroAnimation, FranchiseIntroConfig, HelperCloudStatus, HighlightManagementConfig, InterruptionPlaylistKind } from '../types/highlights';
import type { HighlightCapture, MatchSetup } from '../types/scoring';
import {
  DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG, GOOGLE_STORAGE_ENDPOINT, HIGHLIGHT_NUMBER_LIMITS, highlightConfigIssues, normalizeHighlightConfig,
  type HighlightConfigField, type HighlightConfigIssue, type HighlightNumberField,
} from '../services/highlights/highlightConfig';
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
import { useHighlightManagementConfig, useHighlightManagementConfigState } from '../hooks/useHighlightManagementConfig';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { cssColorToken } from '../utils/cssTokens';
import { ConfirmDialog } from './ConfirmDialog';
import './HighlightManagementPanel.css';

interface TeamOption { id: string; name: string; logoUrl?: string; primaryColor?: string }

const INTERRUPTION_PLAYLISTS: InterruptionPlaylistKind[] = ['match', 'best_catches', 'best_spells', 'best_fielding'];
const ANIMATIONS: FranchiseIntroAnimation[] = ['zoom', 'spin', 'pulse', 'sweep'];
const ANIMATION_LABEL: Record<FranchiseIntroAnimation, string> = { zoom: 'Zoom in', spin: 'Spin in', pulse: 'Pulse', sweep: 'Sweep across' };

function repository(): HighlightRepository {
  const db = realtimeSync.getDatabase();
  if (!db) throw new Error('Scoring database is not connected.');
  return new HighlightRepository(db, tenantPath('scoring'));
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Key-order independent comparison, so a config read back from the database matches the draft it was saved from. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter(key => (value as Record<string, unknown>)[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const sameConfig = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/** Runs one async action at a time; `pending` names the running action so only its button shows progress. */
function useAsyncAction() {
  const running = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const run = useCallback(async (key: string, action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setPending(key);
    try { await action(); }
    finally { running.current = false; setPending(null); }
  }, []);
  return { pending, run };
}

function Spinner() { return <span className="hms__spinner" aria-hidden="true" />; }

function ActionButton({ pending, pendingLabel, children, variant = 'secondary', small, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  pending?: boolean; pendingLabel?: string; variant?: 'primary' | 'secondary' | 'danger'; small?: boolean;
}) {
  return <button type="button" {...props} aria-busy={pending || undefined}
    className={`scoring-admin__btn scoring-admin__btn--${variant}${small ? ' scoring-admin__btn--sm' : ''} hms__btn`}>
    {pending && <Spinner />}{pending ? pendingLabel || 'Working…' : children}
  </button>;
}

/** Collapsible settings group; the summary line keeps the current state visible while closed. */
function Section({ title, summary, defaultOpen = false, children }: { title: string; summary?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  return <details className="scoring-admin__form-card hms__section" open={defaultOpen}>
    <summary className="hms__section-summary">
      <h4 className="hms__section-title">{title}</h4>
      {summary && <span className="hms__section-meta">{summary}</span>}
    </summary>
    <div className="hms__section-body">{children}</div>
  </details>;
}

/** First validation message for each field, so inputs can be marked invalid next to the save summary. */
type FieldIssues = Partial<Record<HighlightConfigField, string>>;
const byField = (issues: HighlightConfigIssue[]): FieldIssues => {
  const map: FieldIssues = {};
  for (const issue of issues) map[issue.field] ??= issue.message;
  return map;
};

/** Labelled text input with an optional hint and an inline validation error wired through aria-invalid/aria-describedby. */
function TextField({ label, hint, error, onValue, ...input }: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  label: string; hint?: ReactNode; error?: string; onValue: (value: string) => void;
}) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const describedBy = [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined;
  // Hint and error sit outside the <label> so they are announced once, as the description, not as part of the name.
  return <div className="scoring-admin__field">
    <label htmlFor={inputId} className="hms__label">{label}</label>
    <input id={inputId} className="scoring-admin__input" {...input} aria-invalid={error ? true : undefined} aria-describedby={describedBy}
      onChange={e => onValue(e.target.value)} />
    {error && <small id={errorId} className="hms__field-error">{error}</small>}
    {hint && <small id={hintId} className="scoring-admin__hint">{hint}</small>}
  </div>;
}

/**
 * Controlled number input whose range comes from HIGHLIGHT_NUMBER_LIMITS. A cleared box is stored as NaN (not 0) and,
 * like out-of-range values, is reported invalid and blocks saving until fixed; nothing is silently restored.
 */
function NumberField({ field, value, hint, onChange }: { field: HighlightNumberField; value: number; hint?: string; onChange: (value: number) => void }) {
  const { min, max, label } = HIGHLIGHT_NUMBER_LIMITS[field];
  const inputId = useId();
  const hintId = useId();
  const invalid = !(Number.isFinite(value) && value >= min && value <= max);
  return <div className="scoring-admin__field">
    <label htmlFor={inputId} className="hms__label">{label}</label>
    <input id={inputId} className="scoring-admin__input" type="number" inputMode="numeric" step={1} min={min} max={max} value={Number.isFinite(value) ? value : ''}
      aria-invalid={invalid || undefined} aria-describedby={hintId}
      onChange={e => onChange(e.target.value.trim() === '' ? Number.NaN : Number(e.target.value))} />
    <small id={hintId} className={invalid ? 'hms__field-error' : 'scoring-admin__hint'}>
      {invalid ? `Enter a number from ${min} to ${max}.` : hint || `${min}–${max}`}
    </small>
  </div>;
}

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
  const connected = !!realtimeSync.getDatabase();
  const { config: saved, error: readError, retry } = useHighlightManagementConfigState();
  const [draft, setDraft] = useState<HighlightManagementConfig>(DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG);
  const [syncedFrom, setSyncedFrom] = useState<HighlightManagementConfig | null>(null);
  const [replacedEdits, setReplacedEdits] = useState(false);
  const { pending, run } = useAsyncAction();
  const titleId = useId();
  const errorsId = useId();
  // Changed snapshots replace the draft (latest saved settings win); warn when that discarded edits from another session.
  // Identical re-deliveries (reconnect, retry) keep local edits.
  if (saved !== syncedFrom) {
    setSyncedFrom(saved);
    if (saved && !sameConfig(saved, syncedFrom)) {
      const hadEdits = !!syncedFrom && !sameConfig(syncedFrom, draft);
      if (hadEdits && !sameConfig(saved, normalizeHighlightConfig(draft))) setReplacedEdits(true);
      setDraft(saved);
    }
  }
  const dirty = !!saved && JSON.stringify(saved) !== JSON.stringify(draft);
  useUnsavedChanges('highlight-settings', dirty, 'Highlight settings');

  const header = <>
    <h3 id={titleId} className="scoring-admin__subsection-title">Highlights storage, cloud sync and interruption scene</h3>
    <p className="scoring-admin__hint">
      Where the OBS helper keeps captured clips, the cloud endpoint and API keys it uses, how OBS plays clips, and the
      rain/interruption scene with franchise intros and live marquee. Saved separately with <strong>Save highlight settings</strong>.
    </p>
  </>;

  if (!connected) {
    return <section id={HIGHLIGHT_SETTINGS_SECTION_ID} className="obs-ws-group hms" aria-labelledby={titleId}>
      {header}
      <div className="hms__state hms__state--error" role="alert">
        <strong>Highlight settings are unavailable.</strong>
        <p>The scoring database is not connected. Check your internet connection, then reload the page.</p>
        <ActionButton onClick={() => window.location.reload()}>Reload page</ActionButton>
      </div>
    </section>;
  }
  if (!saved && readError) {
    return <section id={HIGHLIGHT_SETTINGS_SECTION_ID} className="obs-ws-group hms" aria-labelledby={titleId}>
      {header}
      <div className="hms__state hms__state--error" role="alert">
        <strong>Could not load highlight settings.</strong>
        <p>{readError.message}. Check that you are signed in with access to this tenant and that the connection is online, then try again.</p>
        <ActionButton onClick={retry}>Try again</ActionButton>
      </div>
    </section>;
  }
  if (!saved) {
    return <section id={HIGHLIGHT_SETTINGS_SECTION_ID} className="obs-ws-group hms" aria-labelledby={titleId} aria-busy="true">
      {header}
      <div className="hms__skeleton" role="status" aria-label="Loading highlight settings">
        <span /><span /><span />
      </div>
    </section>;
  }

  const issues = highlightConfigIssues(draft, liveSceneName);
  const fieldIssues = byField(issues);
  const update = (change: (config: HighlightManagementConfig) => HighlightManagementConfig) => setDraft(current => change(structuredClone(current)));
  const canSave = !pending && dirty && issues.length === 0;

  const save = () => run('save', async () => {
    try {
      await repository().saveConfig(normalizeHighlightConfig(draft));
      setReplacedEdits(false);
      onFeedback('Highlight settings saved. Run OBS Match Setup to apply scene changes.');
    } catch (error) { onFeedback(`Could not save highlight settings: ${message(error)}`); }
  });

  const { local, cloud } = draft.storage;
  const storageSummary = !cloud.enabled ? 'Local library only'
    : `${local.enabled && cloud.playback !== 'remote' ? 'Local + cloud' : 'Cloud only'} · ${cloud.bucket || 'no bucket'} · ${PLAYBACK_SHORT[cloud.playback]}`;
  const interruptionSummary = `${draft.interruption.autoStart ? 'Automatic' : 'Manual'} · ${draft.interruption.playlists.length} playlists · ${draft.interruption.sceneName}`;
  const customised = teams.filter(team => draft.franchiseIntros[team.id]).length;

  // Enter in any settings field saves (only when saving is allowed: implicit submission is skipped while Save is disabled).
  return <form id={HIGHLIGHT_SETTINGS_SECTION_ID} className="obs-ws-group hms" aria-labelledby={titleId} noValidate
    onSubmit={event => { event.preventDefault(); if (canSave) void save(); }}>
    {header}
    {readError && <div className="hms__state hms__state--warning" role="alert">
      <strong>Live updates paused.</strong>
      <p>{readError.message}. Changes saved from other sessions will not appear here until the connection recovers.</p>
      <ActionButton onClick={retry}>Reconnect</ActionButton>
    </div>}
    {replacedEdits && <div className="hms__state hms__state--warning" role="status">
      <strong>Settings were updated from another session.</strong>
      <p>Your unsaved edits were replaced with the latest saved settings. Review them and make your changes again if needed.</p>
      <ActionButton onClick={() => setReplacedEdits(false)}>Dismiss</ActionButton>
    </div>}
    <Section title="Storage and cloud" summary={storageSummary} defaultOpen>
      <StorageSettings draft={draft} update={update} issues={fieldIssues} />
    </Section>
    <Section title="Rain and interruption broadcast" summary={interruptionSummary}>
      <InterruptionSettings draft={draft} update={update} issues={fieldIssues} baseUrl={baseUrl} />
    </Section>
    <Section title="Franchise intro screens" summary={`${customised} of ${teams.length} teams customised`}>
      <FranchiseIntroSettings draft={draft} update={update} issues={fieldIssues} teams={teams} onFeedback={onFeedback} savedIntros={saved.franchiseIntros} />
    </Section>
    <div className="hms__savebar" role="region" aria-label="Save highlight settings">
      {issues.length > 0 ? <div id={errorsId} className="hms__errors" role="alert">
        <strong>Fix {issues.length === 1 ? 'this issue' : `these ${issues.length} issues`} before saving:</strong>
        <ul>{issues.map(issue => <li key={issue.message}>{issue.message}</li>)}</ul>
      </div> : <p id={errorsId} className="hms__savebar-status" role="status">{dirty ? 'You have unsaved changes.' : 'All changes saved.'}</p>}
      <div className="scoring-admin__form-actions">
        <ActionButton type="submit" variant="primary" pending={pending === 'save'} pendingLabel="Saving…" disabled={!canSave}
          aria-describedby={errorsId}>Save highlight settings</ActionButton>
        <ActionButton disabled={!dirty || !!pending} onClick={() => setDraft(saved)}>Discard changes</ActionButton>
      </div>
    </div>
  </form>;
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
      <ActionButton onClick={onOpenSettings}>Open highlight settings in OBS Settings</ActionButton>
    </div>
    <HighlightLibrary matches={matches} config={config} onFeedback={onFeedback} />
  </section>;
}

type SectionProps = {
  draft: HighlightManagementConfig;
  update: (change: (config: HighlightManagementConfig) => HighlightManagementConfig) => void;
  issues: FieldIssues;
};

type StorageLocation = 'local' | 'cloud' | 'both';
const PLAYBACK_SHORT: Record<HighlightManagementConfig['storage']['cloud']['playback'], string> = {
  'prefer-local': 'prefer local', sync: 'auto-sync', remote: 'remote stream',
};
const ENDPOINT_PRESETS = [
  { label: 'Google Cloud Storage', value: GOOGLE_STORAGE_ENDPOINT },
  { label: 'AWS S3 (replace region)', value: 'https://s3.us-east-1.amazonaws.com' },
  { label: 'Cloudflare R2 (replace account ID)', value: 'https://ACCOUNT_ID.r2.cloudflarestorage.com' },
];

function StorageSettings({ draft, update, issues }: SectionProps) {
  const { local, cloud } = draft.storage;
  const remoteOnly = cloud.enabled && cloud.playback === 'remote';
  const location: StorageLocation = !cloud.enabled ? 'local' : local.enabled && !remoteOnly ? 'both' : 'cloud';
  const setLocation = (value: StorageLocation) => update(c => {
    c.storage.cloud.enabled = value !== 'local';
    c.storage.local.enabled = value !== 'cloud';
    return c;
  });
  const storageErrorId = useId();
  return <>
    <fieldset className="hms__group">
      <legend>Where clips are kept</legend>
      <div className="scoring-admin__form-grid">
        <label className="scoring-admin__field">Storage location
          <select className="scoring-admin__input" value={location} onChange={e => setLocation(e.target.value as StorageLocation)}
            aria-invalid={issues.storage ? true : undefined} aria-describedby={issues.storage ? storageErrorId : undefined}>
            <option value="local">Local only (OBS computer library)</option>
            <option value="both">Local library + cloud archive</option>
            <option value="cloud">Cloud only (local copy removed after upload)</option>
          </select>
          {issues.storage && <small id={storageErrorId} className="hms__field-error">{issues.storage}</small>}
        </label>
        <TextField label="Local library folder (optional)" value={local.libraryDirectory || ''} placeholder="Defaults to <replay folder>/../Highlight Library"
          hint="Absolute path on the OBS computer." error={issues.libraryDirectory}
          onValue={value => update(c => { c.storage.local.libraryDirectory = value; return c; })} />
      </div>
    </fieldset>
    {cloud.enabled && <>
      <fieldset className="hms__group">
        <legend>Cloud connection</legend>
        <div className="scoring-admin__form-grid">
          <label className="scoring-admin__field">Credential type
            <select className="scoring-admin__input" value={cloud.provider} onChange={e => {
              const provider = e.target.value;
              if (provider === 'google-service-account' || provider === 'hmac') update(c => { c.storage.cloud.provider = provider; return c; });
            }}>
              <option value="google-service-account">Google service account (JSON key)</option>
              <option value="hmac">Access key + secret (S3-compatible)</option>
            </select>
          </label>
          <TextField label="Cloud endpoint (https)" type="url" inputMode="url" list="hms-endpoint-presets" value={cloud.endpoint}
            placeholder={GOOGLE_STORAGE_ENDPOINT} error={issues.endpoint}
            hint="Pick a preset and replace placeholders such as the region or ACCOUNT_ID."
            onValue={value => update(c => { c.storage.cloud.endpoint = value.trim(); return c; })} />
          <datalist id="hms-endpoint-presets">
            {ENDPOINT_PRESETS.map(preset => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
          </datalist>
          <TextField label="Bucket" value={cloud.bucket} spellCheck={false} autoCapitalize="off" error={issues.bucket}
            hint="Lowercase letters, numbers, dots, underscores and hyphens."
            onValue={value => update(c => { c.storage.cloud.bucket = value; return c; })} />
          {cloud.provider === 'hmac' && <TextField label="Region" value={cloud.region} maxLength={32} spellCheck={false} error={issues.region}
            hint="Used for request signing. Use “auto” for Google Storage and R2."
            onValue={value => update(c => { c.storage.cloud.region = value.trim().toLowerCase(); return c; })} />}
          <TextField label="OBS credential profile" value={cloud.credentialProfile} maxLength={64} spellCheck={false} error={issues.credentialProfile}
            onValue={value => update(c => { c.storage.cloud.credentialProfile = value; return c; })} />
        </div>
        <CloudCredentialSettings cloud={cloud} />
      </fieldset>
      <fieldset className="hms__group">
        <legend>Playback and retention</legend>
        <div className="scoring-admin__form-grid">
          <label className="scoring-admin__field">Cloud playback in OBS
            <select className="scoring-admin__input" value={cloud.playback} onChange={e => {
              const mode = e.target.value;
              if (mode === 'prefer-local' || mode === 'sync' || mode === 'remote') update(c => { c.storage.cloud.playback = mode; return c; });
            }}>
              <option value="prefer-local">Prefer local recording, stream if missing</option>
              <option value="sync">Auto-sync: download clips and play from disk</option>
              <option value="remote">Remote only: stream from the cloud (no download)</option>
            </select>
          </label>
          <TextField label="Folder prefix" value={cloud.pathPrefix} hint="Always kept under highlights/." error={issues.pathPrefix}
            onValue={value => update(c => { c.storage.cloud.pathPrefix = value; return c; })} />
          <NumberField field="retentionDays" value={cloud.retentionDays} hint="0 keeps clips forever."
            onChange={value => update(c => { c.storage.cloud.retentionDays = value; return c; })} />
        </div>
        <p className="scoring-admin__hint">
          Auto-sync downloads missing clips for the selected match into Cloud Cache under the OBS library while the Control Dock is open,
          so playback is instant. Remote only ignores local copies and OBS streams each clip from a short-lived signed URL; new
          captures keep their staging copy until the upload succeeds.
        </p>
      </fieldset>
    </>}
  </>;
}

/** Sends API keys straight to the OBS computer over OBS WebSocket. Secrets are never saved in this page or the database. */
function CloudCredentialSettings({ cloud }: { cloud: HighlightManagementConfig['storage']['cloud'] }) {
  const service = useMemo(() => new CloudCredentialService(obsService), []);
  const [connected, setConnected] = useState(obsService.isConnected());
  const [status, setStatus] = useState<HelperCloudStatus>();
  const [checking, setChecking] = useState(false);
  const [serviceAccountJson, setServiceAccountJson] = useState('');
  const [keyFileName, setKeyFileName] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { pending, run: runAction } = useAsyncAction();
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string }>();
  useEffect(() => {
    const unsubscribe = obsService.onConnectionChange(state => setConnected(state === 'connected'));
    return () => { unsubscribe(); };
  }, []);
  const refresh = useCallback(async () => {
    setChecking(true);
    try { setStatus(await service.status()); }
    catch (error) { setFeedback({ tone: 'error', text: `Could not read the OBS helper status: ${message(error)}` }); }
    finally { setChecking(false); }
  }, [service]);
  useEffect(() => {
    if (!connected) { setStatus(undefined); return; }
    let active = true;
    setChecking(true);
    service.status().then(next => { if (active) setStatus(next); }).catch(() => { if (active) setStatus(undefined); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [connected, service]);
  const secure = connected && service.canSendSecrets();
  const problem = status ? cloudUploadProblem({ cloudUpload: status }, cloudConnection(cloud)) : '';
  const clearSecrets = () => { setServiceAccountJson(''); setKeyFileName(''); setAccessKeyId(''); setSecretAccessKey(''); };
  const execute = (key: string, action: () => Promise<HelperCloudStatus>, done: string) => runAction(key, async () => {
    setFeedback(undefined);
    try {
      setStatus(await action());
      clearSecrets();
      setFeedback({ tone: 'ok', text: done });
    } catch (error) { setFeedback({ tone: 'error', text: message(error) }); }
  });
  const install = () => execute('install', () => service.install(cloud, cloud.provider === 'hmac'
    ? { provider: 'hmac', accessKeyId, secretAccessKey }
    : { provider: 'google-service-account', serviceAccountJson }), 'Credentials installed on the OBS computer. Save settings so captures use the same bucket and profile.');
  const remove = () => execute('remove', () => service.remove(cloud.credentialProfile), 'Credentials removed from the OBS computer.')
    .finally(() => setConfirmRemove(false));
  const loadKeyFile = async (file?: File) => {
    if (!file) return;
    setServiceAccountJson(await file.text());
    setKeyFileName(file.name);
  };
  const hasSecret = cloud.provider === 'hmac' ? !!(accessKeyId && secretAccessKey) : !!serviceAccountJson;
  const installBlocker = !connected ? 'Connect OBS first.' : !secure ? 'Connect over localhost or wss:// to send keys.' : !hasSecret
    ? cloud.provider === 'hmac' ? 'Enter the access key ID and secret.' : 'Choose or paste the JSON key.' : '';
  const removeBlocker = !connected ? 'Connect OBS first.' : status?.source === 'script'
    ? 'This key comes from OBS Tools → Scripts; change it there.' : status?.source !== 'admin' ? 'No key installed from this page.' : '';
  const blockerId = useId();
  const statusBadge = !connected ? { tone: 'muted', label: 'OBS not connected' } : checking && !status ? { tone: 'muted', label: 'Checking…' }
    : status?.ready ? problem ? { tone: 'warning', label: 'Installed – settings mismatch' } : { tone: 'ok', label: 'Installed' }
      : { tone: 'error', label: 'Not authorised' };
  const keyKind = status?.provider === 'hmac' ? 'Access key' : 'Service account';
  // These fields sit inside the settings form: Enter installs the key instead of saving settings.
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (event.key !== 'Enter' || !(target instanceof HTMLInputElement) || target.type === 'file' || !event.currentTarget.contains(target)) return;
    event.preventDefault();
    if (!pending && !installBlocker) void install();
  };

  return <div className="hms__credentials" onKeyDown={onKeyDown}>
    <div className="hms__credentials-head">
      <h5 className="hms__group-title">Cloud credentials (API keys)</h5>
      <span className={`hms__badge hms__badge--${statusBadge.tone}`} role="status">{statusBadge.label}</span>
    </div>
    {!connected && <p className="scoring-admin__hint">Connect to OBS in the Connection section above to install or check credentials.</p>}
    {connected && status && !status.ready && <p className="hms__field-error">{status.error || 'The OBS helper has no usable credential.'} Install a key below.</p>}
    {status?.ready && <dl className="hms__facts">
      <dt>{keyKind}</dt><dd>{status.identity || '—'}</dd>
      <dt>Endpoint</dt><dd>{status.endpoint || GOOGLE_STORAGE_ENDPOINT}</dd>
      <dt>Bucket</dt><dd>{status.bucket}</dd>
      <dt>Profile</dt><dd>{status.profile || 'default'}</dd>
      <dt>Fingerprint</dt><dd><code>{status.fingerprint || '—'}</code></dd>
      <dt>Source</dt><dd>{status.source === 'script' ? 'OBS Tools → Scripts' : 'Installed from this page'}</dd>
    </dl>}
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
      </> : <div className="scoring-admin__field">
        <label className="scoring-admin__field">Service-account key file (.json)
          <input className="scoring-admin__input" type="file" accept="application/json,.json" onChange={e => { void loadKeyFile(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {serviceAccountJson && <p className="hms__badge hms__badge--ok" role="status">{keyFileName ? `Key loaded from ${keyFileName}` : 'Key pasted'} – ready to install</p>}
        <button type="button" className="hms__link" aria-expanded={pasteOpen} onClick={() => setPasteOpen(open => !open)}>
          {pasteOpen ? 'Hide paste box' : 'Paste the JSON key instead'}
        </button>
        {pasteOpen && <label className="scoring-admin__field">Paste the JSON key
          <input className="scoring-admin__input" type="password" value={serviceAccountJson} autoComplete="off" spellCheck={false}
            placeholder='{"type": "service_account", ...}' onChange={e => { setServiceAccountJson(e.target.value); setKeyFileName(''); }} />
          <small className="scoring-admin__hint">The key stays hidden while you paste; line breaks between JSON fields are not needed.</small>
        </label>}
      </div>}
    </div>
    <div className="scoring-admin__form-actions">
      <ActionButton pending={pending === 'install'} pendingLabel="Installing…" disabled={!!pending || !!installBlocker}
        aria-describedby={installBlocker ? blockerId : undefined} onClick={() => void install()}>Install on OBS computer</ActionButton>
      <ActionButton pending={checking && !!status} pendingLabel="Checking…" disabled={!!pending || !connected || checking} onClick={() => void refresh()}>Refresh status</ActionButton>
      <ActionButton variant="danger" disabled={!!pending || !!removeBlocker} title={removeBlocker || undefined}
        onClick={() => setConfirmRemove(true)}>Remove from OBS</ActionButton>
    </div>
    {installBlocker && <p id={blockerId} className="scoring-admin__hint">{installBlocker}</p>}
    {feedback && <p className={feedback.tone === 'error' ? 'hms__errors' : 'hms__ok'} role={feedback.tone === 'error' ? 'alert' : 'status'}>{feedback.text}</p>}
    <p className="scoring-admin__hint">
      Keys go directly from this browser to the OBS helper over the OBS WebSocket and are stored only in the OBS settings
      folder (cricket-hms/credentials, owner-only file). They are never saved in this page, the database or Firebase Storage;
      only the fingerprint above is shown afterwards.
    </p>
    <ConfirmDialog open={confirmRemove} title="Remove cloud credentials from OBS?" confirmLabel="Remove credentials" tone="danger"
      pending={pending === 'remove'} pendingMessage="Waiting for the OBS computer to remove the key…"
      onCancel={() => setConfirmRemove(false)} onConfirm={() => void remove()}>
      <p>The key for profile <strong>{cloud.credentialProfile || 'default'}</strong> is deleted from the OBS computer.</p>
      <p>Uploads and cloud playback stop until a key is installed again, unless OBS Tools → Scripts has a fallback key.</p>
    </ConfirmDialog>
  </div>;
}

function InterruptionSettings({ draft, update, issues, baseUrl }: SectionProps & { baseUrl: string }) {
  const interruption = draft.interruption;
  const setNumber = (key: 'introSeconds' | 'segmentSeconds' | 'bestSpellWickets' | 'marqueeSpeedSeconds') => (value: number) =>
    update(c => { c.interruption[key] = value; return c; });
  const overlayUrl = `${baseUrl}/cricket/scorer/obs-interruption`;
  return <>
    <fieldset className="hms__group">
      <legend>Scene and automation</legend>
      <div className="scoring-admin__form-grid">
        <TextField label="OBS scene" value={interruption.sceneName} error={issues.sceneName}
          onValue={value => update(c => { c.interruption.sceneName = value; return c; })} />
      </div>
      <label className="scoring-admin__toggle-label">
        <input type="checkbox" checked={interruption.autoStart} onChange={e => update(c => { c.interruption.autoStart = e.target.checked; return c; })} />
        Start automatically when a match is delayed, postponed or abandoned; return live on resume
      </label>
      <label className="scoring-admin__toggle-label">
        <input type="checkbox" checked={interruption.loop} onChange={e => update(c => { c.interruption.loop = e.target.checked; return c; })} />
        Loop the package until play resumes
      </label>
    </fieldset>
    <PlaylistSettings draft={draft} update={update} issues={issues} />
    <fieldset className="hms__group">
      <legend>Live marquee</legend>
      <label className="scoring-admin__toggle-label">
        <input type="checkbox" checked={interruption.marqueeEnabled} onChange={e => update(c => { c.interruption.marqueeEnabled = e.target.checked; return c; })} />
        Show the live match marquee
      </label>
      <div className="scoring-admin__form-grid">
        <TextField label="Marquee message" value={interruption.marqueeMessage}
          hint={interruption.marqueeEnabled ? 'Scrolls with the live score updates.' : 'Kept for when the marquee is turned on.'}
          onValue={value => update(c => { c.interruption.marqueeMessage = value; return c; })} />
      </div>
    </fieldset>
    <details className="hms__advanced">
      <summary>Advanced timing</summary>
      <div className="scoring-admin__form-grid">
        <NumberField field="introSeconds" value={interruption.introSeconds} onChange={setNumber('introSeconds')} />
        <NumberField field="segmentSeconds" value={interruption.segmentSeconds} hint="0 plays the full clip." onChange={setNumber('segmentSeconds')} />
        <NumberField field="bestSpellWickets" value={interruption.bestSpellWickets} onChange={setNumber('bestSpellWickets')} />
        <NumberField field="marqueeSpeedSeconds" value={interruption.marqueeSpeedSeconds} onChange={setNumber('marqueeSpeedSeconds')} />
      </div>
    </details>
    <p className="scoring-admin__hint">
      OBS browser source: <code>{overlayUrl}</code>. Match Setup adds it to the interruption scene automatically.
    </p>
  </>;
}

const ordinal = (position: number) => ['1st', '2nd', '3rd'][position - 1] || `${position}th`;

/** Playlist selection plus the play order that buildInterruptionPackage follows (the saved array order). */
function PlaylistSettings({ draft, update, issues }: SectionProps) {
  const selected = draft.interruption.playlists;
  const focusAfterMove = useRef<string | null>(null);
  const listId = useId();
  const errorId = useId();
  useEffect(() => {
    if (!focusAfterMove.current) return;
    document.getElementById(focusAfterMove.current)?.focus();
    focusAfterMove.current = null;
  });
  const move = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    update(c => {
      const order = c.interruption.playlists;
      [order[index], order[target]] = [order[target], order[index]];
      return c;
    });
    // Keep focus on the moved playlist; switch direction when it reaches the top or bottom.
    const edge = offset === -1 ? target === 0 : target === selected.length - 1;
    const direction = edge ? (offset === -1 ? 'down' : 'up') : offset === -1 ? 'up' : 'down';
    focusAfterMove.current = `${listId}-${selected[index]}-${direction}`;
  };
  return <fieldset className="hms__group" aria-describedby={issues.playlists ? errorId : undefined}>
    <legend>Package playlists</legend>
    <p className="scoring-admin__hint">Tick the playlists to include, then set the order they play in after the franchise intro.</p>
    {INTERRUPTION_PLAYLISTS.map(kind => <label key={kind} className="scoring-admin__toggle-label">
      <input type="checkbox" checked={selected.includes(kind)} onChange={e => update(c => {
        c.interruption.playlists = e.target.checked ? [...c.interruption.playlists, kind] : c.interruption.playlists.filter(item => item !== kind);
        return c;
      })} /> {getPlaylistStrategy(kind).label}
    </label>)}
    {issues.playlists ? <p id={errorId} className="hms__field-error">{issues.playlists}</p> : <>
      <h5 className="hms__group-title" id={`${listId}-title`}>Play order</h5>
      <ol className="hms__order" aria-labelledby={`${listId}-title`}>
        {selected.map((kind, index) => {
          const label = getPlaylistStrategy(kind).label;
          return <li key={kind} className="hms__order-item">
            <span className="hms__order-label">{label}</span>
            <span className="hms__order-actions">
              <button id={`${listId}-${kind}-up`} type="button" className="scoring-admin__btn scoring-admin__btn--secondary scoring-admin__btn--sm hms__btn"
                aria-label={`Move ${label} up (plays ${ordinal(index + 1)})`} disabled={index === 0} onClick={() => move(index, -1)}>
                <span aria-hidden="true">↑</span> Up
              </button>
              <button id={`${listId}-${kind}-down`} type="button" className="scoring-admin__btn scoring-admin__btn--secondary scoring-admin__btn--sm hms__btn"
                aria-label={`Move ${label} down (plays ${ordinal(index + 1)})`} disabled={index === selected.length - 1} onClick={() => move(index, 1)}>
                <span aria-hidden="true">↓</span> Down
              </button>
            </span>
          </li>;
        })}
      </ol>
    </>}
  </fieldset>;
}

function FranchiseIntroSettings({ draft, update, issues, teams, onFeedback, savedIntros }: SectionProps & {
  teams: TeamOption[]; onFeedback: (message: string) => void; savedIntros: Record<string, FranchiseIntroConfig>;
}) {
  const [uploading, setUploading] = useState('');
  // <input type="color"> needs a hex value, so theme-token defaults are resolved once from CSS.
  const defaults = useMemo(() => ({ primary: cssColorToken('--franchise-intro-primary'), accent: cssColorToken('--franchise-intro-accent') }), []);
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
  return <>
    <p className="scoring-admin__hint">The batting side's intro opens the package. Without a video, the animated logo screen plays for the configured seconds.</p>
    {issues.franchiseIntros && <p className="hms__field-error" role="alert">{issues.franchiseIntros}</p>}
    {teams.length === 0 && <div className="hms__state">
      <strong>No teams yet.</strong>
      <p>Add teams in the auction or in match setup; each team then gets an intro card here.</p>
    </div>}
    <div className="hms__intros">
      {teams.map(team => {
        const intro = draft.franchiseIntros[team.id];
        const logo = intro?.logoUrl || team.logoUrl;
        const unsaved = !sameConfig(intro, savedIntros[team.id]);
        const busy = uploading.startsWith(`${team.id}:`);
        const mediaError = [intro?.videoUrl, intro?.logoUrl].some(url => url && !/^https:\/\//i.test(url));
        return <article key={team.id} className="hms__intro" aria-labelledby={`hms-intro-${team.id}`}
          style={{ ['--hms-primary' as string]: intro?.primaryColor || team.primaryColor || 'var(--app-surface-alt)' }}>
          <div className={`hms__intro-preview hms__intro-preview--${intro?.animation || 'zoom'}`} aria-hidden="true">
            {logo ? <img src={logo} alt="" /> : <span>{team.name.slice(0, 2)}</span>}
          </div>
          <div className="hms__intro-head">
            <strong id={`hms-intro-${team.id}`}>{team.name}</strong>
            {unsaved && <span className="hms__badge hms__badge--warning">Unsaved</span>}
          </div>
          <label className="scoring-admin__field">Animation
            <select className="scoring-admin__select" value={intro?.animation || 'zoom'} onChange={e => setField(team, 'animation', e.target.value)}>
              {ANIMATIONS.map(animation => <option key={animation} value={animation}>{ANIMATION_LABEL[animation]}</option>)}
            </select>
          </label>
          <div className="hms__colors">
            <label className="scoring-admin__field">Primary colour <input type="color" value={intro?.primaryColor || team.primaryColor || defaults.primary} onChange={e => setField(team, 'primaryColor', e.target.value)} /></label>
            <label className="scoring-admin__field">Accent colour <input type="color" value={intro?.secondaryColor || defaults.accent} onChange={e => setField(team, 'secondaryColor', e.target.value)} /></label>
          </div>
          <details className="hms__advanced">
            <summary>Intro video and logo{mediaError && <span className="hms__field-error"> · needs an https:// URL</span>}</summary>
            <TextField label="Intro video URL (https)" type="url" inputMode="url" value={intro?.videoUrl || ''}
              error={intro?.videoUrl && !/^https:\/\//i.test(intro.videoUrl) ? 'Use an https:// URL.' : undefined}
              onValue={value => setField(team, 'videoUrl', value)} />
            <label className="scoring-admin__field">Upload intro video
              <input className="scoring-admin__input" type="file" accept="video/mp4,video/webm,video/quicktime" disabled={!!uploading} onChange={e => void upload(team, 'videoUrl', e.target.files?.[0])} />
            </label>
            <label className="scoring-admin__field">Upload logo override
              <input className="scoring-admin__input" type="file" accept="image/*" disabled={!!uploading} onChange={e => void upload(team, 'logoUrl', e.target.files?.[0])} />
            </label>
          </details>
          {busy && <span className="hms__ok" role="status"><Spinner /> Uploading {uploading.endsWith('videoUrl') ? 'video' : 'logo'}…</span>}
        </article>;
      })}
    </div>
  </>;
}

const STATUS_LABEL: Record<string, string> = {
  saved: 'Saved', queued: 'Queued', uploading: 'Uploading', uploaded: 'Uploaded', error: 'Error', expired: 'Expired', deleted: 'Deleted',
  pending: 'Waiting', running: 'Capturing',
};

function StatusPill({ status, title }: { status?: string; title?: string }) {
  return <span className={`hms__status hms__status--${status || 'none'}`} title={title}>{STATUS_LABEL[status || ''] || '—'}</span>;
}

function HighlightLibrary({ matches, config, onFeedback }: { matches: MatchSetup[]; config: HighlightManagementConfig; onFeedback: (message: string) => void }) {
  const [matchId, setMatchId] = useState('');
  const [loaded, setLoaded] = useState<{ matchId: string; captures: HighlightCapture[] }>({ matchId: '', captures: [] });
  const [loadError, setLoadError] = useState<{ matchId: string; text: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [confirmRetention, setConfirmRetention] = useState(false);
  const captures = loaded.matchId === matchId ? loaded.captures : [];
  const loading = !!matchId && loaded.matchId !== matchId && loadError?.matchId !== matchId;
  const { pending, run } = useAsyncAction();
  const selectable = useMemo(() => matches.filter(match => match.status !== 'scheduled' || match.interruption), [matches]);
  useEffect(() => {
    if (!matchId) return;
    try {
      return repository().subscribeCaptures(matchId, list => setLoaded({ matchId, captures: list.sort((a, b) => b.timestamp - a.timestamp) }),
        error => { setLoadError({ matchId, text: error.message }); onFeedback(`Could not load highlights: ${error.message}`); });
    } catch (error) { setLoadError({ matchId, text: message(error) }); onFeedback(message(error)); }
  }, [matchId, onFeedback, attempt]);
  const relay = (key: string, buttonId: string, done: string) => run(key, async () => {
    try {
      const result = await obsReplaySourceService.executeRelayCommand(matchId, buttonId);
      if (!result.success) throw new Error(result.error || 'OBS dock did not complete the action.');
      onFeedback(done);
    } catch (error) { onFeedback(`${done} failed: ${message(error)}`); }
  });
  const cloud = config.storage.cloud;

  return <div className="scoring-admin__form-card">
    <h3 className="scoring-admin__subsection-title">Highlight library</h3>
    {selectable.length === 0 ? <div className="hms__state">
      <strong>No matches with highlights yet.</strong>
      <p>Clips appear here once a match starts and the OBS dock captures boundaries, wickets or marked fielding moments.</p>
    </div> : <label className="scoring-admin__field">Match
      <select className="scoring-admin__select" value={matchId} onChange={e => { setMatchId(e.target.value); setLoadError(null); }}>
        <option value="">Select a match</option>
        {selectable.map(match => <option key={match.id} value={match.id}>{match.teamA.name} vs {match.teamB.name} · {match.status}</option>)}
      </select>
    </label>}
    {!matchId && selectable.length > 0 && <p className="scoring-admin__hint">Select a match to see its clips, upload status and interruption controls.</p>}
    {matchId && <>
      <div className="hms__toolbar" role="group" aria-label="Interruption highlights on OBS">
        <ActionButton variant="primary" small pending={pending === 'start'} pendingLabel="Starting…" disabled={!!pending}
          onClick={() => void relay('start', '__interruption_start__', 'Interruption highlights started on OBS.')}>Start interruption highlights</ActionButton>
        <ActionButton small pending={pending === 'stop'} pendingLabel="Returning live…" disabled={!!pending}
          onClick={() => void relay('stop', '__interruption_stop__', 'Returned to Live.')}>Stop interruption highlights</ActionButton>
      </div>
      <details className="hms__advanced">
        <summary>Cloud maintenance</summary>
        <div className="hms__toolbar">
          <ActionButton small pending={pending === 'sync'} pendingLabel="Queuing…" disabled={!!pending || !cloud.enabled}
            onClick={() => void relay('sync', '__highlight_sync__', 'Cloud uploads queued on the OBS computer.')}>Retry cloud uploads</ActionButton>
          <ActionButton small variant="danger" disabled={!!pending || !cloud.enabled || !cloud.retentionDays}
            title={!cloud.enabled ? 'Cloud storage is off.' : cloud.retentionDays ? undefined : 'Retention is 0 (keep forever). Set retention days in OBS Settings.'}
            onClick={() => setConfirmRetention(true)}>Apply cloud retention</ActionButton>
        </div>
        {!cloud.enabled ? <p className="scoring-admin__hint">Cloud storage is off. Turn it on in OBS Settings to use these actions.</p>
          : !cloud.retentionDays && <p className="scoring-admin__hint">Retention is set to keep clips forever, so there is nothing to remove.</p>}
      </details>
      <p className="scoring-admin__hint">These actions run on the connected OBS Control Dock and its OBS computer.</p>
      {loadError?.matchId === matchId ? <div className="hms__state hms__state--error" role="alert">
        <strong>Could not load highlights.</strong>
        <p>{loadError.text}. Check the database connection, then try again.</p>
        <ActionButton onClick={() => { setLoadError(null); setAttempt(value => value + 1); }}>Try again</ActionButton>
      </div> : loading ? <div className="hms__skeleton" role="status" aria-label="Loading highlights"><span /><span /><span /></div>
        : captures.length === 0 ? <div className="hms__state">
          <strong>No captured highlights for this match yet.</strong>
          <p>Keep the OBS Control Dock connected on this match with Replay Buffer running. Boundaries, wickets and brilliant catches appear here as they are scored.</p>
        </div> : <div className="hms__table-wrap" tabIndex={0} role="region" aria-label="Captured highlights">
          <table className="hms__table">
            <caption className="hms__caption">{captures.length} captured {captures.length === 1 ? 'moment' : 'moments'}, newest first</caption>
            <thead><tr><th scope="col">Time</th><th scope="col">Inn</th><th scope="col">Moment</th><th scope="col">Player</th><th scope="col">Capture</th><th scope="col">Local</th><th scope="col">Cloud</th></tr></thead>
            <tbody>{captures.map(capture => {
              const problem = capture.error || capture.storage?.cloud?.error || capture.storage?.local?.error;
              return <tr key={capture.id}>
                <td>{new Date(capture.timestamp).toLocaleTimeString()}</td>
                <td>{capture.innings}</td>
                <td>{capture.type}{capture.brilliantCatch ? ' · best catch' : ''}{capture.brilliantFielding ? ' · best fielding' : ''}</td>
                <td>{capture.playerName}</td>
                <td><StatusPill status={capture.status} /></td>
                <td><StatusPill status={capture.storage?.local?.status} /></td>
                <td>
                  <StatusPill status={capture.storage?.cloud?.status} title={capture.storage?.cloud?.path} />
                  {problem && <span className="hms__row-error">{problem}</span>}
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
    </>}
    <ConfirmDialog open={confirmRetention} title="Delete expired cloud clips?" confirmLabel="Delete expired clips" tone="danger"
      pending={pending === 'retention'} pendingMessage="Waiting for the OBS Control Dock to finish…" onCancel={() => setConfirmRetention(false)}
      onConfirm={() => void relay('retention', '__highlight_retention__', 'Expired cloud clips removed by the OBS computer.').finally(() => setConfirmRetention(false))}>
      <p>The OBS computer permanently deletes cloud copies older than <strong>{cloud.retentionDays} days</strong> and marks them Expired.</p>
      <p>Local copies are not affected. This cannot be undone.</p>
    </ConfirmDialog>
  </div>;
}
