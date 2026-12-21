import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HighlightCapture, LiveScore, MatchSetup } from '../types/scoring';
import type { HelperUploadEvent, InterruptionShowState } from '../types/highlights';
import { GOOGLE_STORAGE_ENDPOINT, highlightConfigIssues, normalizeHighlightConfig, normalizeStorageEndpoint, onlyHighlightConfigChanged, validateHighlightConfig, withStoredHighlightConfig } from '../services/highlights/highlightConfig';
import { buildCredentialRequest, CloudCredentialService, type SecureOBSTransport } from '../services/highlights/cloudCredentials';
import { buildInterruptionPackage, buildPlaylist, isPlayable } from '../services/highlights/playlistStrategies';
import { createHighlightStorage } from '../services/highlights/storageProviders';
import { buildInterruptionMarquee, isLogoScreenVisible } from '../services/highlights/interruptionMarquee';
import { ObsHelperChannel, type OBSTransport } from '../services/highlights/obsHelperChannel';
import { mergeHelperEvent } from '../services/highlights/highlightRepository';
import { cloudUploadProblem, HelperUploadStatusSync } from '../services/highlights/uploadStatusSync';

const capture = (id: string, patch: Partial<HighlightCapture> = {}): HighlightCapture => ({
  id, matchId: 'm1', innings: 1, battingTeamId: 'a', bowlingTeamId: 'b', playerId: 'p1', playerName: 'Sam', bowlerId: 'b1',
  type: 'four', stats: id, timestamp: Number(id.replace(/\D/g, '')) || 1, status: 'saved', ...patch,
});

describe('HMS config', () => {
  it('fills defaults, clamps numbers and drops unknown playlists', () => {
    const config = normalizeHighlightConfig({
      storage: { cloud: { enabled: true, pathPrefix: '/clips/', retentionDays: -4 } },
      interruption: { playlists: ['best_catches', 'nope', 'best_catches'], segmentSeconds: 500, introSeconds: '' },
      franchiseIntros: { t1: { animation: 'bounce', videoUrl: ' https://x/intro.mp4 ' } },
    });
    expect(config.storage).toMatchObject({ local: { enabled: true }, cloud: { enabled: true, pathPrefix: 'highlights/clips', retentionDays: 0 } });
    expect(config.interruption).toMatchObject({ playlists: ['best_catches'], segmentSeconds: 60, introSeconds: 6, autoStart: true });
    expect(config.franchiseIntros.t1).toMatchObject({ teamId: 't1', animation: 'zoom', videoUrl: 'https://x/intro.mp4' });
  });

  it('reports storage, scene and media problems', () => {
    const config = normalizeHighlightConfig({
      storage: { local: { enabled: false, libraryDirectory: 'relative/path' }, cloud: { enabled: false } },
      interruption: { sceneName: 'Cricket - Live', playlists: [] },
      franchiseIntros: { t1: { teamName: 'Lions', videoUrl: 'http://insecure' } },
    });
    expect(validateHighlightConfig(config, 'Cricket - Live')).toEqual([
      'Enable local storage, cloud storage, or both.',
      'Local library folder must be an absolute path on the OBS computer.',
      'Choose at least one interruption playlist.',
      'The interruption scene must be different from the Live scene.',
      'Lions: intro media must use an https:// URL.',
    ]);
    expect(validateHighlightConfig(normalizeHighlightConfig())).toEqual([]);
  });

  it('keeps every cloud prefix under the rules-protected highlights root', () => {
    const prefix = (pathPrefix: string) => normalizeHighlightConfig({ storage: { cloud: { pathPrefix } } }).storage.cloud.pathPrefix;
    expect(prefix('')).toBe('highlights');
    expect(prefix('highlights/season-1/')).toBe('highlights/season-1');
    expect(prefix('../../public/./x')).toBe('highlights/public/x');
    expect(validateHighlightConfig(normalizeHighlightConfig({ storage: { cloud: { enabled: true, pathPrefix: 'a?b' } } })))
      .toEqual(['Cloud folder prefix may only contain letters, numbers, spaces, ".", "_", "-", "(", ")" and "/".']);
  });

  it('reports blank or out-of-range edited numbers and checks retention only when cloud storage is on', () => {
    const edited = normalizeHighlightConfig({ storage: { cloud: { enabled: true } } });
    edited.storage.cloud.retentionDays = -1;
    edited.interruption.segmentSeconds = Number.NaN;
    expect(highlightConfigIssues(edited).map(issue => issue.field)).toEqual(['retentionDays', 'segmentSeconds']);
    expect(validateHighlightConfig(edited)).toContain('Seconds per clip must be a number from 0 to 60.');
    edited.storage.cloud.enabled = false;
    expect(highlightConfigIssues(edited).map(issue => issue.field)).toEqual(['segmentSeconds']);
  });

  it('keeps stored highlight settings when other OBS settings are saved from a stale copy', () => {
    const stored = { liveSceneName: 'Live', highlightManagement: { version: 2 } };
    expect(withStoredHighlightConfig({ liveSceneName: 'Main', highlightManagement: { version: 1 } }, stored))
      .toEqual({ liveSceneName: 'Main', highlightManagement: { version: 2 } });
    expect(withStoredHighlightConfig({ liveSceneName: 'Main', highlightManagement: { version: 1 } }, null)).toEqual({ liveSceneName: 'Main' });
  });

  it('detects snapshots that changed only their highlight settings', () => {
    const before = { liveSceneName: 'Live', highlightManagement: { version: 1 } };
    expect(onlyHighlightConfigChanged(before, { liveSceneName: 'Live', highlightManagement: { version: 2 } })).toBe(true);
    expect(onlyHighlightConfigChanged(before, { liveSceneName: 'Main', highlightManagement: { version: 2 } })).toBe(false);
    expect(onlyHighlightConfigChanged(null, before)).toBe(false);
  });
});

describe('Playlist strategies', () => {
  it('selects best spells only for bowlers reaching the wicket threshold, excluding run outs', () => {
    const clips = [
      capture('w1', { type: 'wicket', bowlerId: 'b1', dismissal: 'bowled' }),
      capture('w2', { type: 'wicket', bowlerId: 'b1', dismissal: 'caught' }),
      capture('w3', { type: 'wicket', bowlerId: 'b1', dismissal: 'run_out' }),
      capture('w4', { type: 'wicket', bowlerId: 'b2', dismissal: 'lbw' }),
      capture('w5', { type: 'wicket', bowlerId: 'b2', dismissal: 'stumped', innings: 2 }),
    ];
    expect(buildPlaylist(clips, { kind: 'best_spells', innings: 0 }, 2).map(clip => clip.id)).toEqual(['w1', 'w2']);
  });

  it('filters innings, unplayable clips and orders chronologically', () => {
    const clips = [
      capture('c3'), capture('c1'), capture('c2', { innings: 2 }), capture('c4', { status: 'error' }),
      capture('c5', { storage: { local: { status: 'deleted', updatedAt: 1 } } }),
    ];
    expect(buildPlaylist(clips, { kind: 'match', innings: 1 }).map(clip => clip.id)).toEqual(['c1', 'c3']);
    expect(buildPlaylist(clips, { kind: 'match', innings: 0 }).map(clip => clip.id)).toEqual(['c1', 'c2', 'c3']);
    expect(() => buildPlaylist(clips, { kind: 'player', innings: 1 })).toThrow('Select a player');
  });

  it('treats cloud-only clips as playable once uploaded', () => {
    const deleted = { status: 'deleted' as const, updatedAt: 1 };
    expect(isPlayable(capture('a', { storage: { local: deleted, cloud: { status: 'uploaded', path: 'highlights/x.mp4', updatedAt: 1 } } }))).toBe(true);
    expect(isPlayable(capture('b', { storage: { local: deleted, cloud: { status: 'uploading', updatedAt: 1 } } }))).toBe(false);
  });

  it('builds interruption packages in playlist order without duplicates', () => {
    const clips = [capture('c1', { brilliantCatch: true, type: 'wicket' }), capture('c2'), capture('c3', { innings: 2 })];
    expect(buildInterruptionPackage(clips, ['best_catches', 'match']).map(clip => clip.id)).toEqual(['c1', 'c2', 'c3']);
  });
});

describe('Highlight storage providers', () => {
  const context = { basePath: 'tenants/a/scoring', matchId: 'm1', captureId: 'c1', now: 10 };

  it('sends the helper connection settings without credentials or database URLs', () => {
    const storage = createHighlightStorage(normalizeHighlightConfig({ storage: { cloud: { enabled: true } } }).storage);
    expect(storage.captureInstructions(context)).toEqual({
      local: { enabled: true },
      cloud: { bucket: 'e-auction-store.firebasestorage.app', pathPrefix: 'highlights',
        endpoint: 'https://storage.googleapis.com', provider: 'google-service-account', credentialProfile: 'default' },
    });
    expect(storage.initialState(context, 'Players/Sam/c1.mp4')).toEqual({
      local: { status: 'saved', path: 'Players/Sam/c1.mp4', updatedAt: 10 }, cloud: { status: 'queued', updatedAt: 10 },
    });
  });

  it('accepts custom https endpoints but rejects unsafe endpoints and key-like profile values', () => {
    const cloud = (patch: Record<string, unknown>) => normalizeHighlightConfig({ storage: { cloud: { enabled: true, ...patch } } });
    const custom = cloud({ endpoint: ' https://S3.EU-West-1.Amazonaws.com:443/ ', provider: 'hmac', region: 'EU-West-1' });
    expect(custom.storage.cloud).toMatchObject({ endpoint: 'https://s3.eu-west-1.amazonaws.com', provider: 'hmac', region: 'eu-west-1' });
    expect(validateHighlightConfig(custom)).toEqual([]);
    expect(cloud({ endpoint: 'https://minio.local:9000/storage' }).storage.cloud.endpoint).toBe('https://minio.local:9000/storage');
    expect(normalizeStorageEndpoint('https://storage.googleapis.com')).toBe(GOOGLE_STORAGE_ENDPOINT);
    for (const endpoint of ['http://insecure.example', 'https://user:key@host.example', 'https://host.example/?token=1', 'https://host.example/#x', 'ftp://x'])
      expect(normalizeStorageEndpoint(endpoint)).toBeNull();
    expect(cloud({ provider: 'unknown' }).storage.cloud.provider).toBe('google-service-account');
    const invalid = cloud({ endpoint: 'http://other.example', credentialProfile: '{"private_key":""}', region: 'Bad Region' });
    expect(validateHighlightConfig(invalid)).toEqual([
      expect.stringContaining('endpoint'), expect.stringContaining('region'), expect.stringContaining('credential profile'),
    ]);
  });

  it('stages remote captures without keeping a local copy', () => {
    const config = normalizeHighlightConfig({ storage: { cloud: {
      enabled: true, playback: 'remote', credentialProfile: 'broadcast-host',
    } } });
    expect(createHighlightStorage(config.storage).captureInstructions(context)).toMatchObject({
      local: { enabled: false }, cloud: { credentialProfile: 'broadcast-host' },
    });
  });

  it('merges local and cloud playback sources and rejects disabled storage', () => {
    const storage = createHighlightStorage(normalizeHighlightConfig({ storage: { cloud: { enabled: true } } }).storage);
    expect(storage.playbackSource(capture('c1', { storage: {
      local: { status: 'saved', path: 'p.mp4', updatedAt: 1 }, cloud: { status: 'uploaded', path: 'highlights/p.mp4', updatedAt: 1 },
    } }))).toEqual({ path: 'p.mp4', cloudPath: 'highlights/p.mp4' });
    expect(storage.playbackSource(capture('c2', { storage: { local: { status: 'deleted', updatedAt: 1 } } }))).toBeUndefined();
    expect(() => createHighlightStorage({ local: { enabled: false }, cloud: { ...normalizeHighlightConfig().storage.cloud, enabled: false } }))
      .toThrow('Enable local storage');
  });

  it('expires only uploaded cloud copies older than the retention window', () => {
    const cloud = createHighlightStorage(normalizeHighlightConfig({ storage: { cloud: { enabled: true, retentionDays: 1 } } }).storage).cloud!;
    const uploaded = { status: 'uploaded' as const, path: 'x.mp4', updatedAt: 1 };
    const now = 3 * 86_400_000;
    const expired = cloud.expired([
      capture('old', { timestamp: 0, storage: { cloud: uploaded } }),
      capture('new', { timestamp: now - 1000, storage: { cloud: uploaded } }),
      capture('failed', { timestamp: 0, storage: { cloud: { status: 'error', updatedAt: 1 } } }),
    ], now);
    expect(expired.map(clip => clip.id)).toEqual(['old']);
  });
});

describe('Helper upload status sync', () => {
  const event = (seq: number, patch: Partial<HelperUploadEvent> = {}): HelperUploadEvent => ({
    seq, namespace: 'tenants/a/scoring', matchId: 'm1', captureId: 'c1', cloud: { status: 'uploaded', path: 'highlights/x.mp4', updatedAt: seq }, ...patch,
  });

  it('applies new tenant events once, in sequence order, and rejects unsafe keys', async () => {
    const sink = { applyHelperEvent: vi.fn(async (_event: HelperUploadEvent) => true) };
    const sync = new HelperUploadStatusSync('tenants/a/scoring', sink);
    const log = [event(3), event(2, { captureId: 'c2' }), event(4, { namespace: 'tenants/b/scoring' }),
      event(5, { captureId: '../m2' }), { seq: 6, matchId: 'm1', captureId: 'c3', namespace: 'tenants/a/scoring', cloud: { status: 'hacked', updatedAt: 1 } }];
    expect(await sync.apply({ uploadLog: log })).toBe(2);
    expect(sink.applyHelperEvent.mock.calls.map(([applied]) => applied.seq)).toEqual([2, 3]);
    expect(await sync.apply({ uploadLog: log })).toBe(0);
    expect(await sync.apply({})).toBe(0);
  });

  it('never lets replayed helper events overwrite newer storage states', () => {
    const saved = capture('c1', { storage: { local: { status: 'saved', path: 'p.mp4', updatedAt: 1 }, cloud: { status: 'expired', path: 'x', updatedAt: 9, seq: 5 } } });
    expect(mergeHelperEvent(saved, event(4))).toBeUndefined();
    const merged = mergeHelperEvent(saved, event(6, { local: { status: 'deleted', updatedAt: 6 }, cloud: { status: 'error', error: 'x'.repeat(900), updatedAt: 6 } }));
    expect(merged?.storage?.local).toEqual({ status: 'deleted', updatedAt: 6, seq: 6 });
    expect(merged?.storage?.cloud?.error).toHaveLength(500);
  });

  it('explains when the OBS computer cannot use the configured bucket, endpoint or key type', () => {
    const b = { bucket: 'b' };
    const ready = { ready: true, bucket: 'b', error: '', endpoint: GOOGLE_STORAGE_ENDPOINT, provider: 'google-service-account' };
    expect(cloudUploadProblem({}, b)).toContain('Reload obs-super-movements.py');
    expect(cloudUploadProblem({ cloudUpload: { ready: false, bucket: '', error: 'not configured' } }, b)).toBe('not configured');
    expect(cloudUploadProblem({ cloudUpload: { ready: true, bucket: 'a', error: '' } }, b)).toContain('Bucket mismatch');
    expect(cloudUploadProblem({ cloudUpload: ready }, { ...b, endpoint: GOOGLE_STORAGE_ENDPOINT, provider: 'google-service-account' })).toBe('');
    expect(cloudUploadProblem({ cloudUpload: ready }, { ...b, endpoint: 'https://r2.example' })).toContain('Endpoint mismatch');
    expect(cloudUploadProblem({ cloudUpload: ready }, { ...b, provider: 'hmac' })).toContain('Credential type mismatch');
  });
});

describe('Interruption overlay view model', () => {
  const match = { id: 'm1', teamA: { id: 'a', name: 'Lions' }, teamB: { id: 'b', name: 'Tigers' }, venue: 'Oval',
    interruption: { kind: 'delayed', reason: 'Rain', updatedAt: 1 } } as MatchSetup;

  it('builds marquee updates from the live score', () => {
    const score = { battingTeamId: 'b', runs: 82, wickets: 3, overs: '10.2', runRate: 7.94, target: 150, requiredRate: 7.1,
      currentBatsmen: [{ playerName: 'Ravi', runs: 40, balls: 28, isOnStrike: true }],
      currentBowler: { playerName: 'Ali', wickets: 2, runs: 18, overs: '3' }, partnership: { runs: 30, balls: 20 } } as unknown as LiveScore;
    expect(buildInterruptionMarquee(match, score, ' Resuming at 4 PM ')).toEqual([
      'Match delayed — Rain', 'Tigers 82/3 (10.2 ov) · RR 7.94', 'Target 150 · Need 68 · RRR 7.10',
      'Ravi 40 (28)*', 'Ali 2-18 (3)', 'Partnership 30 (20)', 'Resuming at 4 PM',
    ]);
    expect(buildInterruptionMarquee({ ...match, interruption: null }, null)).toEqual(['Lions vs Tigers · Oval']);
  });

  it('shows the animated logo during the intro window or while no clips exist', () => {
    const show: InterruptionShowState = { active: true, matchId: 'm1', reason: 'Rain', startedAt: 1000, introSeconds: 6, hasIntroVideo: false, clipCount: 3 };
    expect(isLogoScreenVisible(show, 6000)).toBe(true);
    expect(isLogoScreenVisible(show, 8000)).toBe(false);
    expect(isLogoScreenVisible({ ...show, clipCount: 0 }, 99_000)).toBe(true);
    expect(isLogoScreenVisible({ ...show, hasIntroVideo: true }, 1000)).toBe(false);
    expect(isLogoScreenVisible(null, 0)).toBe(false);
  });
});

describe('OBS helper channel', () => {
  let control: Record<string, unknown>;
  let transport: OBSTransport & { request: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    control = { readyAt: Date.now(), saveEnabled: true, replayDirectory: '/r', status: 'completed', entries: ['stale'] };
    transport = {
      isConnected: () => true,
      request: vi.fn(async (type: string, data?: { inputSettings?: { text: string } }) => {
        if (type === 'GetInputSettings') return { inputSettings: { text: JSON.stringify(control) } };
        if (type === 'SetInputSettings') {
          control = JSON.parse(data!.inputSettings!.text);
          if (control.operation === 'sync') control.status = 'completed';
          if (control.operation === 'fail') control = { ...control, status: 'error', error: 'Disk full' };
        }
        return {};
      }),
    } as never;
  });

  it('keeps only persistent keys and resolves on the done state', async () => {
    const result = await new ObsHelperChannel(transport, 'control', 0, 3).send({ operation: 'sync' }, { doneStates: ['completed'] });
    expect(result).toMatchObject({ operation: 'sync', status: 'completed', saveEnabled: true, replayDirectory: '/r' });
    expect(result).not.toHaveProperty('entries');
    expect(transport.request).not.toHaveBeenCalledWith('SaveReplayBuffer');
  });

  it('surfaces helper errors and rejects stale or busy helpers', async () => {
    const channel = new ObsHelperChannel(transport, 'control', 0, 3);
    await expect(channel.send({ operation: 'fail' })).rejects.toThrow('Disk full');
    control = { readyAt: Date.now() - 10_000 };
    await expect(channel.send({ operation: 'sync' })).rejects.toThrow('Load the replay helper');
    control = { readyAt: Date.now(), status: 'playing' };
    await expect(channel.send({ operation: 'sync' })).rejects.toThrow('busy');
  });
});

describe('Cloud credential delivery', () => {
  const target = { ...normalizeHighlightConfig().storage.cloud, bucket: 'hms-clips', credentialProfile: 'truck' };
  const serviceAccountJson = JSON.stringify({ type: 'service_account', client_email: 'hms@p.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', private_key_id: 'k1', extra: 'dropped' });
  let control: Record<string, unknown>;
  let writes: Record<string, unknown>[];
  const transport = (privateChannel: boolean, complete = true) => ({
    isConnected: () => true,
    isPrivateChannel: () => privateChannel,
    request: vi.fn(async (type: string, data?: { inputSettings?: { text: string } }) => {
      if (type === 'GetInputSettings') return { inputSettings: { text: JSON.stringify(control) } };
      if (type === 'SetInputSettings') {
        control = JSON.parse(data!.inputSettings!.text);
        writes.push(control);
        if (complete && control.operation === 'credentials') {
          const { credentialRequest, ...rest } = control as { credentialRequest: Record<string, string> };
          control = { ...rest, status: 'completed', cloudUpload: { ready: true, bucket: credentialRequest.bucket ?? 'hms-clips', error: '',
            profile: credentialRequest.profile, fingerprint: 'abc123', source: 'admin' } };
        }
      }
      return {};
    }),
  }) as unknown as SecureOBSTransport & { request: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    control = { readyAt: Date.now(), status: 'completed', highlightCredentialStore: true };
    writes = [];
  });

  it('builds minimal service-account and HMAC payloads and validates them before sending', () => {
    expect(buildCredentialRequest(target, { provider: 'google-service-account', serviceAccountJson })).toEqual({
      action: 'store', provider: 'google-service-account', profile: 'truck', bucket: 'hms-clips', endpoint: GOOGLE_STORAGE_ENDPOINT,
      serviceAccount: { type: 'service_account', client_email: 'hms@p.iam.gserviceaccount.com', private_key_id: 'k1',
        private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' },
    });
    const hmac = { ...target, provider: 'hmac' as const, endpoint: 'https://acct.r2.cloudflarestorage.com/', region: 'auto' };
    expect(buildCredentialRequest(hmac, { provider: 'hmac', accessKeyId: ' AKIAEXAMPLE123 ', secretAccessKey: 'secret-secret-secret' }))
      .toMatchObject({ endpoint: 'https://acct.r2.cloudflarestorage.com', accessKeyId: 'AKIAEXAMPLE123', region: 'auto' });
    expect(() => buildCredentialRequest(target, { provider: 'google-service-account', serviceAccountJson: '{"type":"user"}' })).toThrow('service_account');
    expect(() => buildCredentialRequest(target, { provider: 'hmac', accessKeyId: 'AKIAEXAMPLE123', secretAccessKey: 'secret-secret-secret' }))
      .toThrow('does not match');
    expect(() => buildCredentialRequest({ ...hmac, endpoint: 'http://plain' }, { provider: 'hmac', accessKeyId: 'AKIAEXAMPLE123', secretAccessKey: 'short' }))
      .toThrow('https://');
  });

  it('never sends secrets over a network-readable OBS connection', async () => {
    const obs = transport(false);
    await expect(new CloudCredentialService(obs).install(target, { provider: 'google-service-account', serviceAccountJson }))
      .rejects.toThrow('private OBS connection');
    expect(obs.request).not.toHaveBeenCalledWith('SetInputSettings', expect.anything());
  });

  it('installs over a private connection and returns only the helper status', async () => {
    const status = await new CloudCredentialService(transport(true)).install(target, { provider: 'google-service-account', serviceAccountJson });
    expect(status).toMatchObject({ ready: true, profile: 'truck', fingerprint: 'abc123' });
    expect(writes[0]).toMatchObject({ operation: 'credentials', status: 'requested', credentialRequest: { profile: 'truck' } });
    expect(JSON.stringify(control)).not.toContain('PRIVATE KEY');
  });

  it('refuses outdated helpers and scrubs the secret when the helper never answers', async () => {
    control = { readyAt: Date.now(), status: 'completed' };
    await expect(new CloudCredentialService(transport(true)).install(target, { provider: 'google-service-account', serviceAccountJson }))
      .rejects.toThrow('Update obs-super-movements.py');
    expect(writes).toEqual([]);
    control = { readyAt: Date.now(), status: 'completed', highlightCredentialStore: true };
    const channel = new ObsHelperChannel(transport(true, false), 'control', 0, 2);
    await expect(new CloudCredentialService(transport(true, false), channel).install(target, { provider: 'google-service-account', serviceAccountJson }))
      .rejects.toThrow('timed out');
    expect(JSON.stringify(control)).not.toContain('PRIVATE KEY');
    expect(control).toMatchObject({ status: 'error' });
  });
});
