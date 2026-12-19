import type { HelperCloudStatus, HelperUploadEvent, HighlightAssetStatus } from '../../types/highlights';
import type { HelperControl } from './obsHelperChannel';
import type { CloudConnection } from './storageProviders';

export interface HelperUploadSink {
  applyHelperEvent(event: HelperUploadEvent): Promise<boolean>;
}

const KEY = /^[A-Za-z0-9_-]{1,128}$/;
const STATUSES: HighlightAssetStatus[] = ['queued', 'saved', 'uploading', 'uploaded', 'error', 'expired', 'deleted'];

const isLocation = (value: unknown) => !!value && typeof value === 'object'
  && STATUSES.includes((value as { status?: HighlightAssetStatus }).status as HighlightAssetStatus)
  && Number.isFinite((value as { updatedAt?: number }).updatedAt);

/** The control source is writable by any OBS WebSocket client, so events are validated before they become RTDB paths. */
export function isHelperUploadEvent(value: unknown): value is HelperUploadEvent {
  const event = value as Partial<HelperUploadEvent> | null;
  return !!event && Number.isSafeInteger(event.seq) && typeof event.namespace === 'string'
    && KEY.test(String(event.matchId)) && KEY.test(String(event.captureId))
    && isLocation(event.cloud) && (event.local === undefined || isLocation(event.local));
}

/** Returns why this OBS computer cannot use the configured cloud storage, or '' when it is authorized for it. */
export function cloudUploadProblem(control: HelperControl, connection: Partial<CloudConnection> & { bucket: string }): string {
  const status = control.cloudUpload as HelperCloudStatus | undefined;
  const { bucket, credentialProfile: profile = 'default', endpoint, provider } = connection;
  if (!status) return 'Reload obs-super-movements.py in OBS to enable authorized cloud uploads.';
  if (!status.ready) return status.error || 'Cloud storage authorization is not configured on the OBS computer.';
  if (status.bucket !== bucket) return `Bucket mismatch: OBS is authorized for ${status.bucket}, but admin settings use ${bucket}.`;
  if ((status.profile || 'default') !== profile) return `Credential profile mismatch: OBS uses ${status.profile || 'default'}, but admin settings use ${profile}.`;
  if (endpoint && status.endpoint && status.endpoint !== endpoint) return `Endpoint mismatch: OBS is authorized for ${status.endpoint}, but admin settings use ${endpoint}.`;
  if (provider && status.provider && status.provider !== provider) return `Credential type mismatch: OBS holds ${status.provider} credentials, but admin settings use ${provider}.`;
  return '';
}

/**
 * Copies OBS-helper storage progress into RTDB. The OBS host never writes the database; the
 * Control Dock applies the helper's heartbeat log once per new sequence number.
 */
export class HelperUploadStatusSync {
  private readonly namespace: string;
  private readonly sink: HelperUploadSink;
  private readonly applied = new Map<string, number>();

  constructor(namespace: string, sink: HelperUploadSink) {
    this.namespace = namespace;
    this.sink = sink;
  }

  /** Applies unseen events for this tenant in sequence order and returns how many were written. */
  async apply(control: HelperControl): Promise<number> {
    const log = Array.isArray(control.uploadLog) ? control.uploadLog : [];
    const events = log.filter(isHelperUploadEvent).filter(event => event.namespace === this.namespace).sort((a, b) => a.seq - b.seq);
    let written = 0;
    for (const event of events) {
      const key = `${event.matchId}/${event.captureId}`;
      if ((this.applied.get(key) ?? 0) >= event.seq) continue;
      await this.sink.applyHelperEvent(event);
      this.applied.set(key, event.seq);
      written++;
    }
    return written;
  }
}
