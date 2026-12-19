import type { HighlightAssetLocation, HighlightStorageConfig, HighlightStorageState } from '../../types/highlights';
import type { HighlightCapture } from '../../types/scoring';

export interface StorageContext {
  basePath: string;
  matchId: string;
  captureId: string;
  now: number;
}

/**
 * Instructions sent to the OBS host helper with every capture. They carry no credentials or
 * database URLs: the helper authorizes uploads with a key kept on the OBS computer.
 */
export interface HelperStorageInstructions {
  local: { enabled: boolean; libraryDirectory?: string };
  cloud?: CloudConnection & { pathPrefix: string };
}

export type CloudConnection = Pick<HighlightStorageConfig['cloud'], 'bucket' | 'endpoint' | 'provider' | 'credentialProfile'>;
/** Non-secret identifiers the helper checks against the credential stored on the OBS computer. */
export function cloudConnection({ bucket, endpoint, provider, credentialProfile }: CloudConnection): CloudConnection {
  return { bucket, endpoint, provider, credentialProfile };
}

/** The helper plays the host file, or signs a short-lived URL for the private cloud object. */
export interface PlaybackSource { path?: string; cloudPath?: string }

export interface HighlightStorageProvider {
  readonly id: keyof HighlightStorageState;
  captureInstructions(context: StorageContext): Partial<HelperStorageInstructions>;
  /** Asset state recorded once the helper confirms the host copy. */
  initialState(context: StorageContext, savedPath?: string): HighlightAssetLocation | undefined;
  playbackSource(capture: HighlightCapture): PlaybackSource | undefined;
}

export class LocalHighlightStorage implements HighlightStorageProvider {
  readonly id = 'local' as const;
  private readonly config: HighlightStorageConfig['local'];
  private readonly remoteOnly: boolean;
  constructor(config: HighlightStorageConfig['local'], remoteOnly = false) {
    this.config = config;
    this.remoteOnly = remoteOnly;
  }

  captureInstructions(): Partial<HelperStorageInstructions> {
    return { local: { enabled: this.config.enabled && !this.remoteOnly,
      ...(this.config.libraryDirectory ? { libraryDirectory: this.config.libraryDirectory } : {}) } };
  }

  initialState(context: StorageContext, savedPath?: string): HighlightAssetLocation {
    // The helper always stages a host copy; cloud-only mode deletes it after upload.
    return { status: 'saved', ...(savedPath ? { path: savedPath } : {}), updatedAt: context.now };
  }

  playbackSource(capture: HighlightCapture): PlaybackSource | undefined {
    if (this.remoteOnly) return undefined;
    const local = capture.storage?.local;
    if (!local) return {};
    return local.status === 'saved' ? (local.path ? { path: local.path } : {}) : undefined;
  }
}

export class GoogleCloudHighlightStorage implements HighlightStorageProvider {
  readonly id = 'cloud' as const;
  private readonly config: HighlightStorageConfig['cloud'];
  constructor(config: HighlightStorageConfig['cloud']) { this.config = config; }

  captureInstructions(): Partial<HelperStorageInstructions> {
    return { cloud: { ...cloudConnection(this.config), pathPrefix: this.config.pathPrefix } };
  }

  initialState(context: StorageContext): HighlightAssetLocation {
    return { status: 'queued', updatedAt: context.now };
  }

  playbackSource(capture: HighlightCapture): PlaybackSource | undefined {
    const cloud = capture.storage?.cloud;
    return cloud?.status === 'uploaded' && cloud.path ? { cloudPath: cloud.path } : undefined;
  }

  /** Cloud copies past the retention window; 0 days keeps everything. */
  expired(captures: HighlightCapture[], now: number): HighlightCapture[] {
    if (!this.config.retentionDays) return [];
    const cutoff = now - this.config.retentionDays * 86_400_000;
    return captures.filter(capture => capture.storage?.cloud?.status === 'uploaded' && !!capture.storage.cloud.path && capture.timestamp < cutoff);
  }
}

/** Composite over the enabled providers so callers never branch on storage type. */
export class HighlightStorage {
  readonly providers: HighlightStorageProvider[];
  constructor(providers: HighlightStorageProvider[]) {
    this.providers = providers;
    if (!providers.length) throw new Error('Enable at least one highlight storage location.');
  }

  get cloud(): GoogleCloudHighlightStorage | undefined {
    return this.providers.find((provider): provider is GoogleCloudHighlightStorage => provider instanceof GoogleCloudHighlightStorage);
  }

  captureInstructions(context: StorageContext): HelperStorageInstructions {
    return Object.assign({ local: { enabled: false } }, ...this.providers.map(provider => provider.captureInstructions(context)));
  }

  initialState(context: StorageContext, savedPath?: string): HighlightStorageState {
    const state: HighlightStorageState = {};
    for (const provider of this.providers) {
      const location = provider.initialState(context, savedPath);
      if (location) state[provider.id] = location;
    }
    return state;
  }

  /** Returns every available source; the helper prefers the host file and falls back to the cloud copy. */
  playbackSource(capture: HighlightCapture): PlaybackSource | undefined {
    const sources = this.providers.map(provider => provider.playbackSource(capture)).filter((source): source is PlaybackSource => !!source);
    return sources.length ? Object.assign({}, ...sources) : undefined;
  }
}

/** Factory: the staging host copy is always produced, even in cloud-only mode. */
export function createHighlightStorage(config: HighlightStorageConfig): HighlightStorage {
  const providers: HighlightStorageProvider[] = [new LocalHighlightStorage(config.local, config.cloud.enabled && config.cloud.playback === 'remote')];
  if (config.cloud.enabled) providers.push(new GoogleCloudHighlightStorage(config.cloud));
  else if (!config.local.enabled) throw new Error('Enable local storage, Google Storage, or both.');
  return new HighlightStorage(providers);
}
