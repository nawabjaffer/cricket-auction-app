import type {
  CloudCredentialProvider, FranchiseIntroAnimation, FranchiseIntroConfig, HighlightManagementConfig, InterruptionPlaylistKind,
} from '../../types/highlights';

export const CRICKET_INTERRUPTION_SCENE = 'Cricket - Interruption Highlights';
export const DEFAULT_HIGHLIGHT_BUCKET = 'e-auction-store.firebasestorage.app';
export const GOOGLE_STORAGE_ENDPOINT = 'https://storage.googleapis.com';
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** Mirrors normalize_endpoint in obs-super-movements.py: https://host[:port][/path], no credentials, query or fragment. */
export function normalizeStorageEndpoint(value: unknown): string | null {
  const raw = text(value);
  if (!raw || /[\s\\?#]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/+$/, '');
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || !/^(\/[A-Za-z0-9._~-]+)*$/.test(path)) return null;
    return `https://${url.host}${path}`;
  } catch { return null; }
}
/** Storage rules deny browser access below this root; the OBS host writes it with a service account. */
export const HIGHLIGHT_CLOUD_ROOT = 'highlights';

/** Forces every cloud prefix under the protected highlights/ root and strips traversal segments. */
export function normalizeCloudPrefix(value: unknown): string {
  const parts = text(value).split('/').map(part => part.trim()).filter(part => part && part !== '.' && part !== '..');
  if (parts[0] !== HIGHLIGHT_CLOUD_ROOT) parts.unshift(HIGHLIGHT_CLOUD_ROOT);
  return parts.join('/');
}

const PLAYLISTS: InterruptionPlaylistKind[] = ['match', 'best_catches', 'best_spells', 'best_fielding'];
const ANIMATIONS: FranchiseIntroAnimation[] = ['zoom', 'spin', 'pulse', 'sweep'];
const PROVIDERS: CloudCredentialProvider[] = ['google-service-account', 'hmac'];

export const DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG: HighlightManagementConfig = {
  storage: {
    local: { enabled: true },
    cloud: { enabled: false, bucket: DEFAULT_HIGHLIGHT_BUCKET, endpoint: GOOGLE_STORAGE_ENDPOINT, provider: 'google-service-account',
      region: 'auto', credentialProfile: 'default',
      playback: 'prefer-local', pathPrefix: 'highlights', retentionDays: 30 },
  },
  interruption: {
    sceneName: CRICKET_INTERRUPTION_SCENE,
    autoStart: true,
    playlists: ['match', 'best_catches', 'best_spells'],
    loop: true,
    introSeconds: 6,
    segmentSeconds: 5,
    bestSpellWickets: 2,
    marqueeEnabled: true,
    marqueeMessage: 'Play will resume shortly. Stay tuned for live action.',
    marqueeSpeedSeconds: 28,
  },
  franchiseIntros: {},
};

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Number(value);
  return value !== '' && value !== null && Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
};

/** Single source for numeric ranges: normalization clamps to these, validation reports values outside them. */
export const HIGHLIGHT_NUMBER_LIMITS = {
  retentionDays: { min: 0, max: 3650, label: 'Cloud retention (days)' },
  introSeconds: { min: 0, max: 60, label: 'Animated logo screen (seconds)' },
  segmentSeconds: { min: 0, max: 60, label: 'Seconds per clip' },
  bestSpellWickets: { min: 1, max: 10, label: 'Best spell wickets' },
  marqueeSpeedSeconds: { min: 8, max: 120, label: 'Marquee loop (seconds)' },
} as const;
export type HighlightNumberField = keyof typeof HIGHLIGHT_NUMBER_LIMITS;
const limited = (field: HighlightNumberField, value: unknown, fallback: number) =>
  clamp(value, HIGHLIGHT_NUMBER_LIMITS[field].min, HIGHLIGHT_NUMBER_LIMITS[field].max, fallback);

function normalizeIntro(teamId: string, raw: Partial<FranchiseIntroConfig>): FranchiseIntroConfig {
  return {
    teamId,
    teamName: text(raw.teamName) || undefined,
    videoUrl: text(raw.videoUrl) || undefined,
    logoUrl: text(raw.logoUrl) || undefined,
    primaryColor: text(raw.primaryColor) || undefined,
    secondaryColor: text(raw.secondaryColor) || undefined,
    animation: ANIMATIONS.includes(raw.animation as FranchiseIntroAnimation) ? raw.animation as FranchiseIntroAnimation : 'zoom',
  };
}

/** Merges partial or legacy RTDB data with defaults so every consumer reads a complete config. */
export function normalizeHighlightConfig(raw?: unknown): HighlightManagementConfig {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<HighlightManagementConfig>;
  const defaults = DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG;
  const local = { ...defaults.storage.local, ...value.storage?.local };
  const cloud = { ...defaults.storage.cloud, ...value.storage?.cloud };
  const interruption = { ...defaults.interruption, ...value.interruption };
  const playlists = Array.isArray(interruption.playlists)
    ? interruption.playlists.filter((kind, index, all) => PLAYLISTS.includes(kind) && all.indexOf(kind) === index)
    : defaults.interruption.playlists;
  return {
    storage: {
      local: { enabled: local.enabled !== false, libraryDirectory: text(local.libraryDirectory) || undefined },
      cloud: {
        enabled: !!cloud.enabled,
        bucket: text(cloud.bucket) || DEFAULT_HIGHLIGHT_BUCKET,
        endpoint: text(cloud.endpoint) ? normalizeStorageEndpoint(cloud.endpoint) ?? text(cloud.endpoint) : GOOGLE_STORAGE_ENDPOINT,
        provider: PROVIDERS.includes(cloud.provider) ? cloud.provider : 'google-service-account',
        region: text(cloud.region).toLowerCase() || 'auto',
        credentialProfile: text(cloud.credentialProfile) || 'default',
        playback: cloud.playback === 'sync' || cloud.playback === 'remote' ? cloud.playback : 'prefer-local',
        pathPrefix: normalizeCloudPrefix(cloud.pathPrefix),
        retentionDays: limited('retentionDays', cloud.retentionDays, 30),
      },
    },
    interruption: {
      sceneName: text(interruption.sceneName) || CRICKET_INTERRUPTION_SCENE,
      autoStart: interruption.autoStart !== false,
      playlists,
      loop: interruption.loop !== false,
      introSeconds: limited('introSeconds', interruption.introSeconds, 6),
      segmentSeconds: limited('segmentSeconds', interruption.segmentSeconds, 5),
      bestSpellWickets: limited('bestSpellWickets', interruption.bestSpellWickets, 2),
      marqueeEnabled: interruption.marqueeEnabled !== false,
      marqueeMessage: text(interruption.marqueeMessage),
      marqueeSpeedSeconds: limited('marqueeSpeedSeconds', interruption.marqueeSpeedSeconds, 28),
    },
    franchiseIntros: Object.fromEntries(Object.entries(value.franchiseIntros || {})
      .filter(([teamId]) => teamId.trim())
      .map(([teamId, intro]) => [teamId, normalizeIntro(teamId, intro || {})])),
  };
}

export type HighlightConfigField = 'storage' | 'endpoint' | 'region' | 'credentialProfile' | 'bucket' | 'pathPrefix'
  | 'libraryDirectory' | 'playlists' | 'sceneName' | 'franchiseIntros' | HighlightNumberField;
export interface HighlightConfigIssue { field: HighlightConfigField; message: string }

/** Field-keyed problems so forms can mark the exact input invalid; an empty list means the config is usable. */
export function highlightConfigIssues(config: HighlightManagementConfig, liveSceneName?: string): HighlightConfigIssue[] {
  const issues: HighlightConfigIssue[] = [];
  const add = (field: HighlightConfigField, message: string) => issues.push({ field, message });
  const { local, cloud } = config.storage;
  if (!local.enabled && !cloud.enabled) add('storage', 'Enable local storage, cloud storage, or both.');
  if (cloud.enabled && normalizeStorageEndpoint(cloud.endpoint) !== cloud.endpoint)
    add('endpoint', 'Cloud endpoint must be an https:// URL without credentials, query or fragment.');
  if (cloud.enabled && !/^[a-z0-9-]{1,32}$/.test(cloud.region))
    add('region', 'Cloud region may only contain lowercase letters, numbers and hyphens (use "auto" when unsure).');
  if (cloud.enabled && !/^[A-Za-z0-9_-]{1,64}$/.test(cloud.credentialProfile))
    add('credentialProfile', 'OBS credential profile must contain 1–64 letters, numbers, underscores or hyphens.');
  if (cloud.enabled && !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(cloud.bucket))
    add('bucket', 'Enter a valid bucket name.');
  if (cloud.enabled && !/^[A-Za-z0-9 ._()/-]+$/.test(cloud.pathPrefix))
    add('pathPrefix', 'Cloud folder prefix may only contain letters, numbers, spaces, ".", "_", "-", "(", ")" and "/".');
  if (local.libraryDirectory && !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(local.libraryDirectory))
    add('libraryDirectory', 'Local library folder must be an absolute path on the OBS computer.');
  if (!config.interruption.playlists.length) add('playlists', 'Choose at least one interruption playlist.');
  if (liveSceneName && config.interruption.sceneName === liveSceneName.trim())
    add('sceneName', 'The interruption scene must be different from the Live scene.');
  for (const intro of Object.values(config.franchiseIntros)) {
    for (const url of [intro.videoUrl, intro.logoUrl]) {
      if (url && !/^https:\/\//i.test(url)) add('franchiseIntros', `${intro.teamName || intro.teamId}: intro media must use an https:// URL.`);
    }
  }
  const numbers: [HighlightNumberField, number, boolean][] = [
    ['retentionDays', cloud.retentionDays, cloud.enabled],
    ['introSeconds', config.interruption.introSeconds, true],
    ['segmentSeconds', config.interruption.segmentSeconds, true],
    ['bestSpellWickets', config.interruption.bestSpellWickets, true],
    ['marqueeSpeedSeconds', config.interruption.marqueeSpeedSeconds, true],
  ];
  for (const [field, value, relevant] of numbers) {
    const { min, max, label } = HIGHLIGHT_NUMBER_LIMITS[field];
    // Unlike normalization (which clamps stored data), an edited out-of-range or blank value must be fixed before saving.
    if (relevant && !(Number.isFinite(value) && value >= min && value <= max)) add(field, `${label} must be a number from ${min} to ${max}.`);
  }
  return issues;
}

/** Returns operator-facing problems; an empty list means the config is usable. */
export function validateHighlightConfig(config: HighlightManagementConfig, liveSceneName?: string): string[] {
  return highlightConfigIssues(config, liveSceneName).map(issue => issue.message);
}

/** Key under `overlayConfig` owned by HighlightRepository; whole-overlay saves must never write it. */
export const HIGHLIGHT_CONFIG_KEY = 'highlightManagement';

type ConfigRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is ConfigRecord => !!value && typeof value === 'object' && !Array.isArray(value);

/** Returns `config` with the highlight settings replaced by the stored copy, so overlay saves cannot roll them back. */
export function withStoredHighlightConfig<T extends object>(config: T, stored: unknown): T {
  const rest: ConfigRecord = { ...(config as ConfigRecord) };
  delete rest[HIGHLIGHT_CONFIG_KEY];
  const current = isRecord(stored) ? stored[HIGHLIGHT_CONFIG_KEY] : undefined;
  return (current === undefined ? rest : { ...rest, [HIGHLIGHT_CONFIG_KEY]: current }) as T;
}

/** True when two overlay snapshots differ only in their highlight settings. */
export function onlyHighlightConfigChanged(previous: unknown, next: unknown): boolean {
  if (!isRecord(previous) || !isRecord(next)) return false;
  const strip = (value: ConfigRecord) => JSON.stringify(withStoredHighlightConfig(value, undefined));
  return strip(previous) === strip(next);
}
