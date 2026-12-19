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
        retentionDays: clamp(cloud.retentionDays, 0, 3650, 30),
      },
    },
    interruption: {
      sceneName: text(interruption.sceneName) || CRICKET_INTERRUPTION_SCENE,
      autoStart: interruption.autoStart !== false,
      playlists,
      loop: interruption.loop !== false,
      introSeconds: clamp(interruption.introSeconds, 0, 60, 6),
      segmentSeconds: clamp(interruption.segmentSeconds, 0, 60, 5),
      bestSpellWickets: clamp(interruption.bestSpellWickets, 1, 10, 2),
      marqueeEnabled: interruption.marqueeEnabled !== false,
      marqueeMessage: text(interruption.marqueeMessage),
      marqueeSpeedSeconds: clamp(interruption.marqueeSpeedSeconds, 8, 120, 28),
    },
    franchiseIntros: Object.fromEntries(Object.entries(value.franchiseIntros || {})
      .filter(([teamId]) => teamId.trim())
      .map(([teamId, intro]) => [teamId, normalizeIntro(teamId, intro || {})])),
  };
}

/** Returns operator-facing problems; an empty list means the config is usable. */
export function validateHighlightConfig(config: HighlightManagementConfig, liveSceneName?: string): string[] {
  const errors: string[] = [];
  if (!config.storage.local.enabled && !config.storage.cloud.enabled) errors.push('Enable local storage, cloud storage, or both.');
  if (config.storage.cloud.enabled && normalizeStorageEndpoint(config.storage.cloud.endpoint) !== config.storage.cloud.endpoint)
    errors.push('Cloud endpoint must be an https:// URL without credentials, query or fragment.');
  if (config.storage.cloud.enabled && !/^[a-z0-9-]{1,32}$/.test(config.storage.cloud.region))
    errors.push('Cloud region may only contain lowercase letters, numbers and hyphens (use "auto" when unsure).');
  if (config.storage.cloud.enabled && !/^[A-Za-z0-9_-]{1,64}$/.test(config.storage.cloud.credentialProfile))
    errors.push('OBS credential profile must contain 1–64 letters, numbers, underscores or hyphens.');
  if (config.storage.cloud.enabled && !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(config.storage.cloud.bucket))
    errors.push('Enter a valid bucket name.');
  if (config.storage.cloud.enabled && !/^[A-Za-z0-9 ._()/-]+$/.test(config.storage.cloud.pathPrefix))
    errors.push('Cloud folder prefix may only contain letters, numbers, spaces, ".", "_", "-", "(", ")" and "/".');
  if (config.storage.local.libraryDirectory && !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(config.storage.local.libraryDirectory))
    errors.push('Local library folder must be an absolute path on the OBS computer.');
  if (!config.interruption.playlists.length) errors.push('Choose at least one interruption playlist.');
  if (liveSceneName && config.interruption.sceneName === liveSceneName.trim())
    errors.push('The interruption scene must be different from the Live scene.');
  for (const intro of Object.values(config.franchiseIntros)) {
    for (const url of [intro.videoUrl, intro.logoUrl]) {
      if (url && !/^https:\/\//i.test(url)) errors.push(`${intro.teamName || intro.teamId}: intro media must use an https:// URL.`);
    }
  }
  return errors;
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
