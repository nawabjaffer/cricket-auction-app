// Highlights Management System (HMS) domain types.

export type HighlightPlaylistKind =
  | 'player' | 'batting' | 'bowling' | 'best_catches' | 'best_fielding' | 'best_spells' | 'match';

/** Playlists that can make up an interruption (rain/delay) highlights package. */
export type InterruptionPlaylistKind = Extract<HighlightPlaylistKind, 'match' | 'best_catches' | 'best_spells' | 'best_fielding'>;

export type HighlightAssetStatus = 'queued' | 'saved' | 'uploading' | 'uploaded' | 'error' | 'expired' | 'deleted';

export interface HighlightAssetLocation {
  status: HighlightAssetStatus;
  /** Local: path relative to the match library. Cloud: object path in the private archive bucket. */
  path?: string;
  error?: string;
  updatedAt: number;
  /** Sequence of the OBS-helper event that produced this state; older helper events are ignored. */
  seq?: number;
}

export interface HighlightStorageState {
  local?: HighlightAssetLocation;
  cloud?: HighlightAssetLocation;
}

export type CloudHighlightPlayback = 'prefer-local' | 'sync' | 'remote';
/** Google service-account JSON key, or S3-compatible HMAC access key (GCS interop, AWS S3, R2, MinIO). */
export type CloudCredentialProvider = 'google-service-account' | 'hmac';

export interface HighlightStorageConfig {
  local: {
    enabled: boolean;
    /** Optional absolute folder on the OBS machine. Defaults to "<replay folder>/../Highlight Library". */
    libraryDirectory?: string;
  };
  cloud: {
    enabled: boolean;
    /** Private bucket; must match the bucket authorized on the OBS computer. */
    bucket: string;
    /** https://host[:port][/path] of the storage API (Google Storage, S3, R2, MinIO). */
    endpoint: string;
    provider: CloudCredentialProvider;
    /** SigV4 region for HMAC keys ("auto" for Google Storage and R2). */
    region: string;
    /** Name of the credential stored on the OBS computer. Secrets themselves never reach the database. */
    credentialProfile: string;
    playback: CloudHighlightPlayback;
    /** Always under highlights/, which Storage rules close to browser clients. */
    pathPrefix: string;
    /** Cloud copies older than this are removed by "Apply retention". 0 keeps them forever. */
    retentionDays: number;
  };
}

export type FranchiseIntroAnimation = 'zoom' | 'spin' | 'pulse' | 'sweep';

export interface FranchiseIntroConfig {
  teamId: string;
  teamName?: string;
  /** Optional intro video played by OBS before the package. */
  videoUrl?: string;
  /** Logo used by the animated intro screen; defaults to the team logo. */
  logoUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  animation: FranchiseIntroAnimation;
}

export interface InterruptionPlaybackConfig {
  sceneName: string;
  /** Start the package automatically when a match is marked delayed/postponed. */
  autoStart: boolean;
  playlists: InterruptionPlaylistKind[];
  loop: boolean;
  /** Seconds shown for the animated logo screen when no intro video exists. */
  introSeconds: number;
  /** Seconds played from the middle of each clip; 0 plays the full clip. */
  segmentSeconds: number;
  /** A bowler qualifies as a "best spell" from this many wickets in an innings. */
  bestSpellWickets: number;
  marqueeEnabled: boolean;
  marqueeMessage: string;
  marqueeSpeedSeconds: number;
}

export interface HighlightManagementConfig {
  storage: HighlightStorageConfig;
  interruption: InterruptionPlaybackConfig;
  franchiseIntros: Record<string, FranchiseIntroConfig>;
}

/** Written to RTDB so the interruption overlay can render the intro and marquee. */
export interface InterruptionShowState {
  active: boolean;
  matchId: string;
  teamId?: string;
  reason: string;
  startedAt: number;
  introSeconds: number;
  hasIntroVideo: boolean;
  clipCount: number;
}

/** Storage progress published by the OBS helper heartbeat and applied to RTDB by the Control Dock. */
export interface HelperUploadEvent {
  seq: number;
  namespace: string;
  matchId: string;
  captureId: string;
  cloud: HighlightAssetLocation;
  local?: HighlightAssetLocation;
}

export interface HelperCloudStatus {
  ready: boolean;
  bucket: string;
  error: string;
  profile?: string;
  provider?: CloudCredentialProvider;
  endpoint?: string;
  region?: string;
  /** Service-account email or masked access key ID. */
  identity?: string;
  /** Short non-reversible hash so operators can confirm which key is installed. */
  fingerprint?: string;
  /** "admin" when delivered from the admin page, "script" when set in OBS Tools > Scripts. */
  source?: 'admin' | 'script';
}
