export const CRICKET_SUPER_MOVEMENTS_CONTROL = 'Cricket Super Movements Control';

export interface OBSTransport {
  isConnected(): boolean;
  request<T = unknown>(requestType: string, requestData?: Record<string, unknown>): Promise<T>;
}

export type HelperStatus = 'armed' | 'requested' | 'copying' | 'saved' | 'playing' | 'completed' | 'error';

export interface HelperControl extends Record<string, unknown> {
  requestId?: string;
  status?: HelperStatus;
  error?: string;
  readyAt?: number;
  savedPath?: string;
}

export interface HelperSendOptions {
  /** Trigger SaveReplayBuffer after arming; the helper copies the saved file. */
  saveReplay?: boolean;
  signal?: AbortSignal;
  doneStates?: HelperStatus[];
  /** Verify the Replay Buffer is running before saving; defaults to saveReplay. */
  requireBuffer?: boolean;
  /** Extra precondition checked against the current control state before readiness checks. */
  validate?: (control: HelperControl) => void;
  notReadyMessage?: string;
}

const BUSY: HelperStatus[] = ['armed', 'copying', 'playing', 'requested'];
// Only Match Setup settings survive between commands so stale playlist data never leaks into a new request.
const PERSISTENT_KEYS = ['saveEnabled', 'highlightsEnabled', 'replayDirectory', 'readyAt'];
/** Keys the helper scrubs on its next tick; the browser also strips them whenever it rewrites the control text. */
export const SECRET_KEYS = ['credentialRequest'];
const withoutSecrets = (control: HelperControl): HelperControl =>
  Object.fromEntries(Object.entries(control).filter(([key]) => !SECRET_KEYS.includes(key))) as HelperControl;

/**
 * Command channel to the OBS host helper (obs-super-movements.py) through a hidden
 * text source, the only shared state reachable by both OBS WebSocket and OBS scripts.
 */
export class ObsHelperChannel {
  private readonly transport: OBSTransport;
  private readonly inputName: string;
  private readonly pollMs: number;
  private readonly attempts: number;

  constructor(transport: OBSTransport, inputName = CRICKET_SUPER_MOVEMENTS_CONTROL, pollMs = 200, attempts = 200) {
    this.transport = transport;
    this.inputName = inputName;
    this.pollMs = pollMs;
    this.attempts = attempts;
  }

  async read(): Promise<HelperControl> {
    const response = await this.transport.request<{ inputSettings: { text?: string } }>('GetInputSettings', { inputName: this.inputName });
    return JSON.parse(response.inputSettings.text || '{}') as HelperControl;
  }

  private write(control: HelperControl): Promise<unknown> {
    return this.transport.request('SetInputSettings', { inputName: this.inputName, overlay: true, inputSettings: { text: JSON.stringify(control) } });
  }

  async assertReady(options: Pick<HelperSendOptions, 'validate' | 'notReadyMessage'> = {}): Promise<HelperControl> {
    if (!this.transport.isConnected()) throw new Error('Connect OBS before using highlights.');
    const control = await this.read();
    options.validate?.(control);
    if (control.status && BUSY.includes(control.status)) throw new Error('OBS replay helper is busy. Return live or wait for the current operation.');
    if (Date.now() - Number(control.readyAt || 0) > 5000)
      throw new Error(options.notReadyMessage || 'Load the replay helper in OBS Tools > Scripts and run Match Setup.');
    return control;
  }

  async send(payload: Record<string, unknown>, options: HelperSendOptions = {}): Promise<HelperControl> {
    const { saveReplay = false, signal, doneStates = ['saved', 'playing', 'completed'], requireBuffer = saveReplay } = options;
    const aborted = () => { if (signal?.aborted) throw new Error('Cancelled by user.'); };
    aborted();
    const control = await this.assertReady(options);
    if (requireBuffer) {
      const buffer = await this.transport.request<{ outputActive: boolean }>('GetReplayBufferStatus');
      if (!buffer.outputActive) throw new Error('Enable and start the OBS Replay Buffer.');
    }
    const base = Object.fromEntries(PERSISTENT_KEYS.filter(key => key in control).map(key => [key, control[key]]));
    const requestId = crypto.randomUUID();
    await this.write({ ...base, ...payload, requestId, armedAt: Date.now(), status: saveReplay ? 'armed' : 'requested', error: '', savedPath: '' });
    try {
      aborted();
      if (saveReplay) await this.transport.request('SaveReplayBuffer');
      for (let attempt = 0; attempt < this.attempts; attempt++) {
        aborted();
        const state = await this.read();
        if (state.requestId !== requestId) throw new Error('Another OBS operator replaced the highlight request.');
        if (state.status && doneStates.includes(state.status)) return state;
        if (state.status === 'error') throw new Error(state.error || 'OBS highlight operation failed.');
        await new Promise(resolve => setTimeout(resolve, this.pollMs));
      }
      throw new Error('OBS replay helper timed out. Check disk space and the OBS script log.');
    } catch (error) {
      await this.releaseFailed(requestId, error);
      throw error;
    }
  }

  private async releaseFailed(requestId: string, error: unknown): Promise<void> {
    try {
      const state = await this.read();
      if (state.requestId === requestId && (state.status === 'armed' || state.status === 'requested'))
        await this.write({ ...withoutSecrets(state), status: 'error', error: error instanceof Error ? error.message : String(error) });
      else if (SECRET_KEYS.some(key => key in state)) await this.write(withoutSecrets(state));
    } catch (cleanupError) { console.error('[ObsHelperChannel] Could not clear failed request:', cleanupError); }
  }
}
