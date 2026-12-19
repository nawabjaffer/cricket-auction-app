import type { CloudCredentialProvider, HelperCloudStatus, HighlightStorageConfig } from '../../types/highlights';
import { normalizeStorageEndpoint } from './highlightConfig';
import { ObsHelperChannel, type OBSTransport } from './obsHelperChannel';

/** OBS WebSocket transport that can tell whether the socket is private (wss:// or loopback on the OBS computer). */
export interface SecureOBSTransport extends OBSTransport {
  isPrivateChannel(): boolean;
}

export type CloudCredentialInput =
  | { provider: 'google-service-account'; serviceAccountJson: string }
  | { provider: 'hmac'; accessKeyId: string; secretAccessKey: string };

type CloudTarget = Pick<HighlightStorageConfig['cloud'], 'bucket' | 'endpoint' | 'provider' | 'region' | 'credentialProfile'>;

const SERVICE_ACCOUNT_KEYS = ['type', 'project_id', 'private_key_id', 'private_key', 'client_email', 'client_id', 'token_uri'];
const PROFILE = /^[A-Za-z0-9_-]{1,64}$/;
const BUCKET = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const ACCESS_KEY = /^[A-Za-z0-9/+=._-]{8,128}$/;
const SECRET = /^\S{16,256}$/;

export const INSECURE_CHANNEL_MESSAGE = 'Credentials are only sent over a private OBS connection. Open this admin page on the OBS '
  + 'computer and connect to localhost, or connect through a trusted wss:// endpoint.';

/** Validates a Google service-account key and keeps only the fields the helper needs to authenticate. */
export function parseServiceAccount(json: string): Record<string, string> {
  let account: Record<string, unknown>;
  try { account = JSON.parse(json) as Record<string, unknown>; } catch { throw new Error('Service-account key is not valid JSON.'); }
  if (!account || account.type !== 'service_account' || !String(account.client_email || '').includes('@')
    || !String(account.private_key || '').includes('PRIVATE KEY'))
    throw new Error('Paste a Google service_account JSON key with client_email and private_key.');
  return Object.fromEntries(SERVICE_ACCOUNT_KEYS.filter(key => account[key]).map(key => [key, String(account[key])]));
}

/** Builds the one-shot helper payload. It travels only over OBS WebSocket and is never stored by the browser. */
export function buildCredentialRequest(target: CloudTarget, input: CloudCredentialInput): Record<string, unknown> {
  const endpoint = normalizeStorageEndpoint(target.endpoint);
  if (!endpoint) throw new Error('Cloud endpoint must be an https:// URL without credentials, query or fragment.');
  if (!BUCKET.test(target.bucket)) throw new Error('Enter a valid bucket name.');
  if (!PROFILE.test(target.credentialProfile)) throw new Error('Credential profile must be 1–64 letters, numbers, - or _.');
  if (input.provider !== target.provider) throw new Error('Credential type does not match the selected provider.');
  const base = { action: 'store', provider: input.provider as CloudCredentialProvider, profile: target.credentialProfile,
    bucket: target.bucket, endpoint };
  if (input.provider === 'google-service-account')
    return { ...base, serviceAccount: parseServiceAccount(input.serviceAccountJson) };
  const accessKeyId = input.accessKeyId.trim();
  const secretAccessKey = input.secretAccessKey.trim();
  if (!ACCESS_KEY.test(accessKeyId) || !SECRET.test(secretAccessKey)) throw new Error('Enter a valid access key ID and secret.');
  if (!/^[a-z0-9-]{1,32}$/.test(target.region)) throw new Error('Enter a valid region, or "auto".');
  return { ...base, region: target.region, accessKeyId, secretAccessKey };
}

/**
 * Installs and removes cloud credentials on the OBS computer. Secrets go straight from this browser to the
 * OBS helper over the authenticated OBS WebSocket; the helper stores them in the OBS config folder (0600)
 * and scrubs them from the control source. Only the status and fingerprint come back.
 */
export class CloudCredentialService {
  private readonly transport: SecureOBSTransport;
  private readonly channel: ObsHelperChannel;

  constructor(transport: SecureOBSTransport, channel = new ObsHelperChannel(transport)) {
    this.transport = transport;
    this.channel = channel;
  }

  canSendSecrets(): boolean {
    return this.transport.isConnected() && this.transport.isPrivateChannel();
  }

  async status(): Promise<HelperCloudStatus | undefined> {
    if (!this.transport.isConnected()) return undefined;
    return (await this.channel.read()).cloudUpload as HelperCloudStatus | undefined;
  }

  async install(target: CloudTarget, input: CloudCredentialInput): Promise<HelperCloudStatus> {
    const credentialRequest = buildCredentialRequest(target, input);
    if (!this.canSendSecrets()) throw new Error(INSECURE_CHANNEL_MESSAGE);
    return this.send(credentialRequest);
  }

  async remove(profile: string): Promise<HelperCloudStatus> {
    if (!PROFILE.test(profile)) throw new Error('Credential profile must be 1–64 letters, numbers, - or _.');
    return this.send({ action: 'remove', profile });
  }

  private async send(credentialRequest: Record<string, unknown>): Promise<HelperCloudStatus> {
    const state = await this.channel.send({ operation: 'credentials', credentialRequest }, {
      doneStates: ['completed'],
      validate: control => {
        if (!control.highlightCredentialStore) throw new Error('Update obs-super-movements.py in OBS to manage credentials from the admin page.');
      },
      notReadyMessage: 'Load obs-super-movements.py in OBS Tools > Scripts before installing credentials.',
    });
    const status = state.cloudUpload as HelperCloudStatus | undefined;
    if (!status) throw new Error('OBS did not report the credential status.');
    return status;
  }
}
