import { obsService } from './obsService';
import { CRICKET_SUPER_MOVEMENTS_CONTROL, ObsHelperChannel } from './highlights/obsHelperChannel';
import { CRICKET_INTERRUPTION_SCENE } from './highlights/highlightConfig';
import type { OBSReplayButton, OBSReplayConfig } from '../types/scoring';

export const CRICKET_STREAMING_COLLECTION = 'Cricket Match Streaming';
export const CRICKET_REPLAY_INPUT = 'Cricket Replay VLC';
export const CRICKET_REPLAY_SCENE = 'Cricket - Replay';
export const CRICKET_LIVE_SCENE = 'Cricket - Live';
export const CRICKET_REPLAY_MEDIA_INPUT = 'Cricket Replay Media';
export const CRICKET_DRS_MEDIA_INPUT = 'Cricket DRS Replay Media';
export const CRICKET_DRS_SOURCE = 'Cricket DRS Instant Replay Source';
export const CRICKET_REPLAY_VLC_INPUT = 'Cricket Replay VLC';
export const CRICKET_CAMERA_REPLAY_SCENE = 'Cricket - Camera 1 Replay';
export const CRICKET_REPLAY_VLC_SCENE = 'Cricket - Replay VLC Fallback';
export const CRICKET_REPLAY_SPEED_PERCENT = 60;
export const CRICKET_OVERLAY_WIDTH = 1920;
export const CRICKET_OVERLAY_HEIGHT = 1080;
export const CRICKET_HIGHLIGHTS_SCENE = 'Match Highlights';
export const CRICKET_PLAYER_HIGHLIGHTS_SCENE = 'Cricket - Highlights';
export const CRICKET_HIGHLIGHT_CLIP = 'Cricket Highlight Clip';
export const CRICKET_FRANCHISE_INTRO = 'Cricket Franchise Intro';
export const CRICKET_INTERRUPTION_OVERLAY = 'Cricket Interruption Overlay';
export { CRICKET_INTERRUPTION_SCENE };
export const CRICKET_HIGHLIGHTS_INPUT = 'Cricket Match Highlights VLC';
export { CRICKET_SUPER_MOVEMENTS_CONTROL };

export interface CricketStreamingPresetOptions {
  cameraCount: number;
  mobileCameraCount: number;
  microphoneCount: number;
  includeDesktopAudio: boolean;
  replayDurationSeconds: number;
  drsDurationSeconds?: number;
  overlayUrl?: string;
  replayDirectory?: string;
  matchHighlightsEnabled?: boolean;
  saveSuperMovements?: boolean;
  automaticHighlights?: boolean;
  highlightSceneName?: string;
  overBreakSceneName?: string;
  /** Builds the rain/interruption highlights scene (requires automaticHighlights). */
  interruptionHighlights?: boolean;
  interruptionSceneName?: string;
  /** Browser source URL for the animated franchise intro and live marquee. */
  interruptionOverlayUrl?: string;
}

export interface CricketStreamingPresetResult {
  collectionName: string;
  scenes: string[];
  warnings: string[];
  replaySourceName?: string;
  replaySourceNames: string[];
  replayDurationSeconds: number;
  replayDirectory?: string;
}

interface SceneListResponse {
  scenes: Array<{ sceneName: string }>;
}

interface InputListResponse {
  inputs: Array<{ inputName: string; inputKind: string }>;
}

interface InputKindListResponse {
  inputKinds: string[];
}

interface SceneItemsResponse {
  sceneItems: Array<{ sourceName: string; sceneItemId: number }>;
}

interface OBSVersionResponse {
  platform?: string;
}

interface OBSProfileParameterResponse {
  parameterValue?: string | null;
}

interface OBSRecordDirectoryResponse {
  recordDirectory?: string;
}

function uniqueNames(names: string[]): string[] {
  return [...new Set(names.filter(Boolean))];
}

function availableKinds(kinds: Set<string>, candidates: string[]): string[] {
  const resolved: string[] = [];
  for (const candidate of candidates) {
    const exact = [...kinds].find(kind => kind === candidate || kind.startsWith(`${candidate}_v`));
    if (exact && !resolved.includes(exact)) resolved.push(exact);
  }
  return resolved;
}

function sameInputKind(existing: string, candidate: string): boolean {
  return existing === candidate || existing.startsWith(`${candidate}_v`) || candidate.startsWith(`${existing}_v`);
}

export function inferDesktopReplayDirectory(recordDirectory: string, platform: string): string | undefined {
  const normalized = recordDirectory.trim().replace(/\\/g, '/').replace(/\/$/, '');
  const os = platform.toLowerCase();
  const windowsHome = normalized.match(/^([a-z]:\/Users\/[^/]+)/i)?.[1];
  if (os.includes('win') && windowsHome && /\/(?:Videos|Documents|Desktop)$/i.test(normalized)) {
    return `${windowsHome}/Desktop/Cricket Replays`;
  }
  const macHome = normalized.match(/^(\/Users\/[^/]+)/)?.[1];
  if (os.includes('mac') && macHome && /\/(?:Movies|Documents|Desktop)$/i.test(normalized)) {
    return `${macHome}/Desktop/Cricket Replays`;
  }
  return undefined;
}

function availableKind(kinds: Set<string>, preferred: string, fallbacks: string[]): string | undefined {
  return availableKinds(kinds, [preferred, ...fallbacks])[0];
}

class OBSStreamingPresetService {
  private replayEventUnsubscribe: (() => void) | null = null;
  private capturingDRS = false;
  private normalReplaySeconds = 14;
  private replayRecoveryTimer: ReturnType<typeof setTimeout> | undefined;

  async createCricketMatchSetup(options: CricketStreamingPresetOptions): Promise<CricketStreamingPresetResult> {
    if (!obsService.isConnected()) throw new Error('Connect to OBS before creating the streaming setup.');

    const warnings: string[] = [];
    const sceneNames: string[] = [];
    const collections = await obsService.request<{ sceneCollections: string[]; currentSceneCollectionName: string }>('GetSceneCollectionList');
    if (collections.sceneCollections.includes(CRICKET_STREAMING_COLLECTION)) {
      if (collections.currentSceneCollectionName !== CRICKET_STREAMING_COLLECTION) {
        await obsService.request('SetCurrentSceneCollection', { sceneCollectionName: CRICKET_STREAMING_COLLECTION });
      }
    } else {
      await obsService.request('CreateSceneCollection', { sceneCollectionName: CRICKET_STREAMING_COLLECTION });
    }

    const [sceneList, inputList, kindList, version] = await Promise.all([
      obsService.request<SceneListResponse>('GetSceneList'),
      obsService.request<InputListResponse>('GetInputList'),
      obsService.request<InputKindListResponse>('GetInputKindList'),
      obsService.request<OBSVersionResponse>('GetVersion'),
    ]);
    const specialInputs = await obsService.request<Record<string, string>>('GetSpecialInputs').catch(() => ({} as Record<string, string>));
    const scenes = new Set(sceneList.scenes.map(scene => scene.sceneName));
    const inputs = new Map(inputList.inputs.map(input => [input.inputName, input.inputKind]));
    const kinds = new Set(kindList.inputKinds);
    const sceneItems = new Map<string, Set<string>>();
    const replayDurationSeconds = Math.max(5, Math.min(120, Number(options.replayDurationSeconds) || 14));
    const drsDurationSeconds = Math.max(5, Math.min(120, Number(options.drsDurationSeconds) || 40));
    let replayDirectory: string | undefined;
    try {
      const outputMode = await obsService.request<OBSProfileParameterResponse>('GetProfileParameter', {
        parameterCategory: 'Output',
        parameterName: 'Mode',
      });
      const categories = outputMode.parameterValue?.toLowerCase() === 'advanced'
        ? ['AdvOut', 'SimpleOutput']
        : ['SimpleOutput', 'AdvOut'];
      for (const category of categories) {
        try {
          const setting = await obsService.request<OBSProfileParameterResponse>('GetProfileParameter', {
            parameterCategory: category,
            parameterName: 'RecRBTime',
          });
          const seconds = Number(setting.parameterValue);
          if (Number.isFinite(seconds) && seconds > 0) {
            const requiredSeconds = Math.max(replayDurationSeconds, drsDurationSeconds);
            if (seconds < requiredSeconds) {
              const buffer = await obsService.request<{ outputActive: boolean }>('GetReplayBufferStatus');
              if (buffer.outputActive) {
                warnings.push(`Stop the OBS Replay Buffer and rerun Match Setup to increase capture to ${requiredSeconds} seconds for DRS.`);
              } else {
                await obsService.request('SetProfileParameter', {
                  parameterCategory: category, parameterName: 'RecRBTime', parameterValue: String(requiredSeconds),
                });
              }
            }
            break;
          }
        } catch { /* this output mode may not expose the replay setting */ }
      }
    } catch {
      warnings.push(`Verify the OBS Replay Buffer duration is at least ${Math.max(replayDurationSeconds, drsDurationSeconds)} seconds; this OBS version did not expose its profile settings.`);
    }

    try {
      const current = await obsService.request<OBSRecordDirectoryResponse>('GetRecordDirectory');
      replayDirectory = current.recordDirectory;
      const requested = options.replayDirectory?.trim()
        || inferDesktopReplayDirectory(current.recordDirectory || '', version.platform || '');
      if (requested && requested !== current.recordDirectory) {
        await obsService.request('SetRecordDirectory', { recordDirectory: requested });
        replayDirectory = requested;
      } else if (!requested && current.recordDirectory) {
        warnings.push(`Could not infer OBS user's Desktop from its current folder; replay clips will stay in ${current.recordDirectory}. Enter the Desktop path in Match Setup to change it.`);
      }
    } catch (error) {
      warnings.push(`Could not read/set OBS's replay output folder: ${error instanceof Error ? error.message : String(error)}`);
    }

    const ensureScene = async (name: string) => {
      if (!scenes.has(name)) {
        await obsService.request('CreateScene', { sceneName: name });
        scenes.add(name);
      }
      sceneNames.push(name);
    };

    const ensureSceneItem = async (sceneName: string, sourceName: string) => {
      let existing = sceneItems.get(sceneName);
      if (!existing) {
        const response = await obsService.request<SceneItemsResponse>('GetSceneItemList', { sceneName });
        existing = new Set(response.sceneItems.map(item => item.sourceName));
        sceneItems.set(sceneName, existing);
      }
      if (existing.has(sourceName)) return;
      await obsService.request('CreateSceneItem', { sceneName, sourceName });
      existing.add(sourceName);
    };

    const removeManagedInput = async (inputName: string) => {
      if (!inputs.has(inputName)) return;
      try {
        await obsService.request('RemoveInput', { inputName });
        inputs.delete(inputName);
      } catch (error) {
        warnings.push(`Could not remove preset source ${inputName}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    const removeManagedScene = async (sceneName: string) => {
      if (!scenes.has(sceneName)) return;
      try {
        await obsService.request('RemoveScene', { sceneName });
        scenes.delete(sceneName);
      } catch (error) {
        warnings.push(`Could not remove preset scene ${sceneName}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    const removeSceneItem = async (sceneName: string, sourceName: string) => {
      const response = await obsService.request<SceneItemsResponse>('GetSceneItemList', { sceneName });
      const item = response.sceneItems.find(sceneItem => sceneItem.sourceName === sourceName);
      if (item) await obsService.request('RemoveSceneItem', { sceneName, sceneItemId: item.sceneItemId });
      sceneItems.delete(sceneName);
    };

    const ensureInput = async (sceneName: string, inputName: string, inputKinds: string | string[] | undefined, inputSettings?: Record<string, unknown>): Promise<boolean> => {
      const candidates = (Array.isArray(inputKinds) ? inputKinds : inputKinds ? [inputKinds] : []).filter(kind => kinds.has(kind));
      if (candidates.length === 0) {
        warnings.push(`No compatible OBS source type is available for ${inputName}. Check OBS version and installed plugins.`);
        return false;
      }
      const existingKind = inputs.get(inputName);
      if (existingKind) {
        const existingCandidate = candidates.find(candidate => sameInputKind(existingKind, candidate));
        if (!existingCandidate) {
          warnings.push(`${inputName} already exists with kind ${existingKind}, not a supported requested kind (${candidates.join(', ')}); left it unchanged.`);
          return false;
        }
        await ensureSceneItem(sceneName, inputName);
        if (inputSettings) {
          try {
            await obsService.request('SetInputSettings', { inputName, inputSettings, overlay: true });
          } catch (error) {
            warnings.push(`Could not update settings for ${inputName}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return true;
      }
      const rejected: string[] = [];
      for (const candidate of candidates) {
        try {
          await obsService.request('CreateInput', {
            sceneName,
            inputName,
            inputKind: candidate,
            ...(inputSettings ? { inputSettings } : {}),
          });
          inputs.set(inputName, candidate);
          const knownItems = sceneItems.get(sceneName);
          knownItems?.add(inputName);
          return true;
        } catch (error) {
          rejected.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      warnings.push(`OBS rejected every advertised source kind for ${inputName} (${rejected.join(' | ')}). That source was skipped; the rest of Match Setup continued.`);
      return false;
    };

    const platform = (version.platform || '').toLowerCase();
    const windows = platform.includes('win');
    const mac = platform.includes('mac');
    const videoKinds = availableKinds(kinds, windows
      ? ['dshow_input', 'av_capture_input', 'v4l2_input']
      : mac
        ? ['av_capture_input', 'dshow_input', 'v4l2_input']
        : ['v4l2_input', 'dshow_input', 'av_capture_input']);
    const audioInputKinds = availableKinds(kinds, windows
      ? ['wasapi_input_capture', 'coreaudio_input_capture', 'pulse_input_capture']
      : mac
        ? ['coreaudio_input_capture', 'wasapi_input_capture', 'pulse_input_capture']
        : ['pulse_input_capture', 'wasapi_input_capture', 'coreaudio_input_capture']);
    const audioOutputKinds = availableKinds(kinds, windows
      ? ['wasapi_output_capture', 'coreaudio_output_capture', 'pulse_output_capture']
      : mac
        ? ['coreaudio_output_capture', 'wasapi_output_capture', 'pulse_output_capture']
        : ['pulse_output_capture', 'wasapi_output_capture', 'coreaudio_output_capture']);

    const liveScene = CRICKET_LIVE_SCENE;
    const audioScene = 'Cricket - Audio';
    const startingSoonScene = 'Cricket - Starting Soon';
    await ensureScene(startingSoonScene);
    await ensureScene(liveScene);
    await ensureScene(audioScene);
    await ensureScene(CRICKET_REPLAY_SCENE);
    await ensureScene(CRICKET_CAMERA_REPLAY_SCENE);
    await ensureScene(CRICKET_REPLAY_VLC_SCENE);
    await ensureScene('Cricket - DRS');

    const desiredCameraCount = Math.min(8, Math.max(1, Math.floor(options.cameraCount)));
    const desiredMobileCameraCount = Math.min(4, Math.max(0, Math.floor(options.mobileCameraCount)));
    const desiredMicrophoneCount = Math.min(4, Math.max(0, Math.floor(options.microphoneCount)));
    const browserKind = availableKind(kinds, 'browser_source', []);
    const overlaySettings = options.overlayUrl ? {
      url: options.overlayUrl,
      width: CRICKET_OVERLAY_WIDTH,
      height: CRICKET_OVERLAY_HEIGHT,
      fps: 30,
      shutdown: false,
      restart_when_active: true,
    } : undefined;
    await obsService.request('SetCurrentProgramScene', { sceneName: liveScene });

    const startingSoonMediaKind = availableKind(kinds, 'ffmpeg_source', []);
    if (startingSoonMediaKind) {
      const created = await ensureInput(startingSoonScene, 'Cricket Starting Soon Media', startingSoonMediaKind, {
        is_local_file: true,
        local_file: '',
        loop: true,
        restart_on_activate: true,
        close_when_inactive: false,
      });
      if (created) warnings.push('Choose the intro/starting-soon clip in Cricket Starting Soon Media properties.');
    } else {
      warnings.push('OBS Media Source is unavailable for Starting Soon.');
    }

    if (windows) {
      const windowCaptureKind = availableKind(kinds, 'window_capture', []);
      if (windowCaptureKind) {
        const created = await ensureInput(startingSoonScene, 'Cricket Starting Soon Window Capture', windowCaptureKind);
        if (created) warnings.push('Choose the target window in Cricket Starting Soon Window Capture properties.');
      } else {
        warnings.push('OBS Window Capture source is unavailable for Starting Soon.');
      }
    }
    await ensureSceneItem(startingSoonScene, audioScene);

    for (let index = desiredCameraCount + 1; index <= 8; index += 1) {
      await removeManagedInput(`Cricket Camera ${index}`);
      await removeManagedInput(`Cricket Overlay Camera ${index}`);
      await removeManagedScene(`Cricket - Camera ${index}`);
    }
    for (let index = desiredMobileCameraCount + 1; index <= 4; index += 1) {
      await removeManagedInput(`Cricket DroidCam ${index}`);
      await removeManagedInput(`Cricket Overlay Mobile ${index}`);
      await removeManagedScene(`Cricket - Mobile Camera ${index}`);
    }
    for (let index = desiredMicrophoneCount + 1; index <= 4; index += 1) {
      await removeManagedInput(`Cricket Microphone ${index}`);
    }
    if (!options.includeDesktopAudio) {
      await removeManagedInput('Cricket Desktop Audio');
    }
    for (let index = 1; index <= 4; index += 1) {
      const specialMic = specialInputs[`mic${index}`];
      if (specialMic && index > desiredMicrophoneCount) await removeSceneItem(audioScene, specialMic);
      const specialDesktop = specialInputs[`desktop${index}`];
      if (specialDesktop && !options.includeDesktopAudio) await removeSceneItem(audioScene, specialDesktop);
    }
    if (!options.overlayUrl) {
      for (let index = 1; index <= 8; index += 1) await removeManagedInput(`Cricket Overlay Camera ${index}`);
      for (let index = 1; index <= 4; index += 1) await removeManagedInput(`Cricket Overlay Mobile ${index}`);
    }

    const cameraSceneNames: string[] = [];
    for (let index = 1; index <= desiredCameraCount; index += 1) {
      const sceneName = `Cricket - Camera ${index}`;
      const inputName = `Cricket Camera ${index}`;
      await ensureScene(sceneName);
      const videoAdded = await ensureInput(sceneName, inputName, videoKinds);
      const overlayAdded = overlaySettings && browserKind
        ? await ensureInput(sceneName, `Cricket Overlay Camera ${index}`, browserKind, overlaySettings)
        : false;
      if (overlaySettings && !browserKind && index === 1) warnings.push('OBS Browser Source is unavailable; install/enable the OBS browser source plugin to add the score overlay.');
      await ensureSceneItem(sceneName, audioScene);
      if (videoAdded || overlayAdded) cameraSceneNames.push(sceneName);
    }
    if (cameraSceneNames.length > 0) {
      await ensureSceneItem(liveScene, cameraSceneNames[0]);
      await removeSceneItem(CRICKET_CAMERA_REPLAY_SCENE, audioScene);
      await ensureSceneItem(CRICKET_CAMERA_REPLAY_SCENE, cameraSceneNames[0]);
      for (const sceneName of cameraSceneNames) await removeSceneItem(CRICKET_REPLAY_SCENE, sceneName);
      await removeSceneItem(CRICKET_REPLAY_SCENE, audioScene);
      await ensureSceneItem(CRICKET_REPLAY_SCENE, CRICKET_CAMERA_REPLAY_SCENE);
      await ensureSceneItem(CRICKET_REPLAY_VLC_SCENE, cameraSceneNames[0]);
    } else {
      await ensureSceneItem(liveScene, audioScene);
      await ensureSceneItem(CRICKET_CAMERA_REPLAY_SCENE, audioScene);
      await ensureSceneItem(CRICKET_REPLAY_SCENE, CRICKET_CAMERA_REPLAY_SCENE);
      await ensureSceneItem(CRICKET_REPLAY_VLC_SCENE, audioScene);
    }
    if (cameraSceneNames[0]) await removeSceneItem('Cricket - DRS', cameraSceneNames[0]);
    await removeSceneItem('Cricket - DRS', audioScene);
    await removeSceneItem('Cricket - DRS', CRICKET_CAMERA_REPLAY_SCENE);

    const mobileKind = [...kinds].find(kind => /droid.?cam/i.test(kind));
    for (let index = 1; index <= desiredMobileCameraCount; index += 1) {
      const sceneName = `Cricket - Mobile Camera ${index}`;
      await ensureScene(sceneName);
      await ensureSceneItem(sceneName, audioScene);
      if (!mobileKind) {
        warnings.push('DroidCam OBS source was not found. Install/enable the DroidCam OBS plugin, then run Match Setup again.');
      } else {
        await ensureInput(sceneName, `Cricket DroidCam ${index}`, mobileKind);
      }
      if (overlaySettings && browserKind) await ensureInput(sceneName, `Cricket Overlay Mobile ${index}`, browserKind, overlaySettings);
    }

    for (let index = 1; index <= 4; index += 1) {
      const specialName = specialInputs[`mic${index}`];
      if (specialName && index <= options.microphoneCount) {
        await ensureSceneItem(audioScene, specialName);
      } else if (index <= options.microphoneCount) {
        const created = await ensureInput(audioScene, `Cricket Microphone ${index}`, audioInputKinds);
        if (created) warnings.push(`Choose the device for Cricket Microphone ${index} in OBS source properties.`);
      }
      const desktopName = specialInputs[`desktop${index}`];
      if (options.includeDesktopAudio && desktopName) await ensureSceneItem(audioScene, desktopName);
    }
    if (options.includeDesktopAudio && !specialInputs.desktop1) {
      const created = await ensureInput(audioScene, 'Cricket Desktop Audio', audioOutputKinds);
      if (created) warnings.push('Choose the desktop audio device in OBS source properties.');
    }

    const replaySourceNames: string[] = [];
    let replaySourceName: string | undefined;
    const mediaKind = availableKind(kinds, 'ffmpeg_source', []);
    if (mediaKind && await ensureInput(CRICKET_CAMERA_REPLAY_SCENE, CRICKET_REPLAY_MEDIA_INPUT, mediaKind, {
      is_local_file: true,
      local_file: '',
      speed_percent: CRICKET_REPLAY_SPEED_PERCENT,
      loop: false,
      restart_on_activate: true,
      close_when_inactive: false,
    })) {
      replaySourceNames.push(CRICKET_REPLAY_MEDIA_INPUT);
      replaySourceName = CRICKET_REPLAY_MEDIA_INPUT;
    } else if (!mediaKind) {
      warnings.push('OBS Media Source (ffmpeg_source) is unavailable.');
    }

    if (mediaKind) await ensureInput('Cricket - DRS', CRICKET_DRS_MEDIA_INPUT, mediaKind, {
      is_local_file: true, local_file: '', speed_percent: CRICKET_REPLAY_SPEED_PERCENT,
      loop: false, restart_on_activate: false, close_when_inactive: false,
    });

    const vlcKind = availableKind(kinds, 'vlc_source', []);
    if (vlcKind) {
      if (await ensureInput(CRICKET_REPLAY_VLC_SCENE, CRICKET_REPLAY_VLC_INPUT, vlcKind, {
        playlist: [],
        loop: false,
        shuffle: false,
      })) {
        replaySourceNames.push(CRICKET_REPLAY_VLC_INPUT);
        if (!replaySourceName) replaySourceName = CRICKET_REPLAY_VLC_INPUT;
      }
    } else {
      warnings.push('VLC Video Source is unavailable. Install VLC and the OBS VLC source, then run Match Setup again.');
    }

    const overBreakScene = options.overBreakSceneName || 'InBetweenOver';
    await ensureScene(overBreakScene);
    if (overlaySettings && browserKind) {
      await ensureInput(overBreakScene, 'Cricket Over Break Overlay', browserKind, overlaySettings);
    }
    await ensureSceneItem(overBreakScene, audioScene);
    if (options.automaticHighlights) {
      const scene = options.highlightSceneName || CRICKET_PLAYER_HIGHLIGHTS_SCENE;
      if (scene === liveScene || scene === CRICKET_HIGHLIGHTS_SCENE && options.matchHighlightsEnabled)
        throw new Error('Choose a separate scene for normal-speed highlights, not Live or the legacy VLC playlist scene.');
      await ensureScene(scene);
      if (!mediaKind) throw new Error('Automatic highlights requires OBS Media Source.');
      if (!await ensureInput(scene, CRICKET_HIGHLIGHT_CLIP, mediaKind, {
        is_local_file: true, local_file: '', speed_percent: 100, loop: false,
        restart_on_activate: false, close_when_inactive: false,
      })) throw new Error('Could not create the normal-speed highlight media source.');
      const textKind = availableKind(kinds, 'text_gdiplus', ['text_ft2_source']);
      const statsExisted = inputs.has('Cricket Highlight Stats');
      if (!await ensureInput(scene, 'Cricket Highlight Stats', textKind, { text: '', font: { face: 'Arial', size: 36 }, color: 0xFFFFFFFF }))
        throw new Error('Automatic highlights requires OBS Text source.');
      if (!statsExisted) {
        const item = await obsService.request<{ sceneItemId: number }>('GetSceneItemId', { sceneName: scene, sourceName: 'Cricket Highlight Stats' });
        await obsService.request('SetSceneItemTransform', { sceneName: scene, sceneItemId: item.sceneItemId,
          sceneItemTransform: { positionX: 40, positionY: 980 } });
      }
    }
    if (options.automaticHighlights && options.interruptionHighlights) {
      const scene = options.interruptionSceneName || CRICKET_INTERRUPTION_SCENE;
      if ([liveScene, options.highlightSceneName || CRICKET_PLAYER_HIGHLIGHTS_SCENE, options.overBreakSceneName || 'InBetweenOver'].includes(scene))
        throw new Error('Choose a separate scene for interruption highlights.');
      await ensureScene(scene);
      await ensureInput(scene, CRICKET_HIGHLIGHT_CLIP, mediaKind);
      if (!await ensureInput(scene, CRICKET_FRANCHISE_INTRO, mediaKind, {
        is_local_file: false, input: '', speed_percent: 100, loop: false, restart_on_activate: false, close_when_inactive: false,
      })) throw new Error('Could not create the franchise intro media source.');
      if (inputs.has('Cricket Highlight Stats')) {
        await ensureSceneItem(scene, 'Cricket Highlight Stats');
        const item = await obsService.request<{ sceneItemId: number }>('GetSceneItemId', { sceneName: scene, sourceName: 'Cricket Highlight Stats' });
        // Keep clip stats clear of the bottom marquee.
        await obsService.request('SetSceneItemTransform', { sceneName: scene, sceneItemId: item.sceneItemId, sceneItemTransform: { positionX: 40, positionY: 40 } });
      }
      if (options.interruptionOverlayUrl && browserKind) {
        await ensureInput(scene, CRICKET_INTERRUPTION_OVERLAY, browserKind, {
          url: options.interruptionOverlayUrl, width: CRICKET_OVERLAY_WIDTH, height: CRICKET_OVERLAY_HEIGHT,
          fps: 30, shutdown: false, restart_when_active: true,
        });
      } else warnings.push('Interruption intro animation and marquee need the OBS Browser Source.');
      await ensureSceneItem(scene, audioScene);
    }
    if (options.matchHighlightsEnabled) {
      await ensureScene(CRICKET_HIGHLIGHTS_SCENE);
      if (vlcKind) {
        await ensureInput(CRICKET_HIGHLIGHTS_SCENE, CRICKET_HIGHLIGHTS_INPUT, vlcKind, {
          playlist: [], loop: false, shuffle: false,
        });
      } else warnings.push('Match Highlights requires VLC Video Source. Install VLC and rerun Match Setup.');
    }
    if (options.saveSuperMovements || options.matchHighlightsEnabled || options.automaticHighlights) {
      const textKind = availableKind(kinds, 'text_gdiplus', ['text_ft2_source']);
      const created = await ensureInput(audioScene, CRICKET_SUPER_MOVEMENTS_CONTROL, textKind, {
        text: JSON.stringify({ saveEnabled: !!options.saveSuperMovements, highlightsEnabled: !!options.matchHighlightsEnabled, replayDirectory: replayDirectory || '' }),
      });
      if (created) {
        const items = await obsService.request<SceneItemsResponse>('GetSceneItemList', { sceneName: audioScene });
        const control = items.sceneItems.find(item => item.sourceName === CRICKET_SUPER_MOVEMENTS_CONTROL);
        if (control) await obsService.request('SetSceneItemEnabled', { sceneName: audioScene, sceneItemId: control.sceneItemId, sceneItemEnabled: false });
      } else warnings.push('Super Movements requires an OBS Text source for script communication.');
      warnings.push('Load obs-super-movements.py in OBS Tools > Scripts (Python required) to copy Super Movements and refresh the Match Highlights playlist. The browser cannot install OBS scripts.');
    } else if (inputs.has(CRICKET_SUPER_MOVEMENTS_CONTROL)) {
      await obsService.request('SetInputSettings', { inputName: CRICKET_SUPER_MOVEMENTS_CONTROL, inputSettings: { text: JSON.stringify({ saveEnabled: false, highlightsEnabled: false }) }, overlay: true });
    }

    const instantReplayKind = [...kinds].find(kind => /(?:instant.*replay|replay.*source|source.*replay)/i.test(kind));
    if (instantReplayKind === 'replay_source') {
      await ensureInput(CRICKET_CAMERA_REPLAY_SCENE, 'Cricket Instant Replay Source', instantReplayKind, {
        source: 'Cricket Camera 1', duration: replayDurationSeconds * 1000, speed_percent: CRICKET_REPLAY_SPEED_PERCENT,
        end_action: 1, visibility_action: 2,
      });
      await ensureInput('Cricket - DRS', CRICKET_DRS_SOURCE, instantReplayKind, {
        source: 'Cricket Camera 1', duration: drsDurationSeconds * 1000, speed_percent: CRICKET_REPLAY_SPEED_PERCENT,
        frame_step_count: 1, end_action: 1, visibility_action: 2,
      });
    }
    if (replaySourceNames.length > 0) this.configureLatestReplaySource(replaySourceNames, replayDurationSeconds);

    await obsService.request('SetCurrentProgramScene', { sceneName: liveScene });

    try {
      const replayStatus = await obsService.request<{ outputActive: boolean }>('GetReplayBufferStatus');
      if (!replayStatus.outputActive) await obsService.request('StartReplayBuffer');
    } catch (error) {
      warnings.push(`Replay Buffer could not be started. Enable it in OBS Output settings: ${error instanceof Error ? error.message : String(error)}`);
    }

    return {
      collectionName: CRICKET_STREAMING_COLLECTION,
      scenes: uniqueNames(sceneNames),
      warnings: [...new Set(warnings)],
      replaySourceName,
      replaySourceNames,
      replayDurationSeconds,
      replayDirectory,
    };
  }

  configureLatestReplaySource(inputNames?: string | string[], durationSeconds?: number, config: Partial<OBSReplayConfig> = {}): void {
    this.normalReplaySeconds = Math.max(5, Math.min(120, durationSeconds ?? config.replayDurationSeconds ?? this.normalReplaySeconds));
    this.replayEventUnsubscribe?.();
    this.replayEventUnsubscribe = null;
    if (this.replayRecoveryTimer) clearTimeout(this.replayRecoveryTimer);
    const names = Array.isArray(inputNames) ? inputNames.filter(Boolean) : inputNames ? [inputNames] : [];
    if (names.length === 0) return;
    this.replayEventUnsubscribe = obsService.onEvent((event, data) => {
      if (event === 'CurrentProgramSceneChanged') {
        if (this.replayRecoveryTimer) clearTimeout(this.replayRecoveryTimer);
        const sceneName = (data as { sceneName?: string } | null)?.sceneName;
        const replayScenes = [config.replaySceneName || CRICKET_REPLAY_SCENE, CRICKET_CAMERA_REPLAY_SCENE, CRICKET_REPLAY_VLC_SCENE];
        if (sceneName && replayScenes.includes(sceneName)) {
          this.replayRecoveryTimer = setTimeout(() => {
            void this.recoverReplayScene(sceneName, config.liveSceneName || CRICKET_LIVE_SCENE);
          }, Math.ceil(this.normalReplaySeconds * 1000 * 100 / CRICKET_REPLAY_SPEED_PERCENT) + 5000);
        }
      }
      if (event !== 'ReplayBufferSaved') return;
      const savedReplayPath = (data as { savedReplayPath?: string } | null)?.savedReplayPath;
      if (savedReplayPath && !this.capturingDRS) void Promise.all(names.map(name => this.playLatestReplay(name, savedReplayPath)));
    });
  }

  private async recoverReplayScene(replayScene: string, liveScene: string): Promise<void> {
    try {
      if (!obsService.isConnected()) return;
      const current = await obsService.request<{ currentProgramSceneName: string }>('GetCurrentProgramScene');
      if (current.currentProgramSceneName === replayScene) {
        await obsService.request('SetCurrentProgramScene', { sceneName: liveScene });
      }
    } catch (error) { console.error('[OBS Replay] Live recovery failed:', error); }
  }

  async saveSuperMovement(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('Cancelled by user.');
    const channel = new ObsHelperChannel(obsService, CRICKET_SUPER_MOVEMENTS_CONTROL, 200, 150);
    await channel.send({ operation: 'super_movement' }, {
      saveReplay: true, requireBuffer: false, signal, doneStates: ['saved'],
      validate: control => { if (!control.saveEnabled) throw new Error('Enable Save Super Movements and run Match Setup first.'); },
      notReadyMessage: 'Load the Super Movements Python script in OBS Tools > Scripts first.',
    });
  }

  async openDRSReview(inputName = CRICKET_DRS_MEDIA_INPUT, sceneName = 'Cricket - DRS', signal?: AbortSignal, durationSeconds = 40): Promise<void> {
    if (!obsService.isConnected()) throw new Error('Connect OBS before opening DRS review.');
    if (signal?.aborted) throw new Error('Cancelled by user.');
    if (this.capturingDRS) throw new Error('DRS capture is already in progress.');
    this.capturingDRS = true;
    let unsubscribe = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener = () => {};
    try {
      const buffer = await obsService.request<{ outputActive: boolean }>('GetReplayBufferStatus');
      if (signal?.aborted) throw new Error('Cancelled by user.');
      if (!buffer.outputActive) throw new Error('Start the OBS Replay Buffer before opening DRS review.');
      const mode = await obsService.request<OBSProfileParameterResponse>('GetProfileParameter', { parameterCategory: 'Output', parameterName: 'Mode' });
      const category = mode.parameterValue?.toLowerCase() === 'advanced' ? 'AdvOut' : 'SimpleOutput';
      const duration = await obsService.request<OBSProfileParameterResponse>('GetProfileParameter', { parameterCategory: category, parameterName: 'RecRBTime' });
      const requiredSeconds = Math.max(5, Math.min(120, durationSeconds));
      if (!Number.isFinite(Number(duration.parameterValue)) || Number(duration.parameterValue) < requiredSeconds) {
        throw new Error(`DRS requires a ${requiredSeconds}-second OBS Replay Buffer. Stop the buffer and rerun Match Setup, then allow it to fill.`);
      }
      const savedPath = await new Promise<string>((resolve, reject) => {
      abortListener = () => reject(new Error('Cancelled by user.'));
      if (signal?.aborted) { abortListener(); return; }
      signal?.addEventListener('abort', abortListener, { once: true });
        unsubscribe = obsService.onEvent((event, data) => {
          const path = (data as { savedReplayPath?: string } | null)?.savedReplayPath;
          if (event === 'ReplayBufferSaved' && path) resolve(path);
        });
        timer = setTimeout(() => reject(new Error('OBS did not save the DRS clip within 15 seconds. Check Replay Buffer.')), 15_000);
        void obsService.request('SaveReplayBuffer').catch(reject);
      });
      if (signal?.aborted) throw new Error('Cancelled by user.');
      await obsService.request('SetInputSettings', {
        inputName, overlay: true,
        inputSettings: { local_file: savedPath, is_local_file: true, speed_percent: CRICKET_REPLAY_SPEED_PERCENT, loop: false, restart_on_activate: false, close_when_inactive: false },
      });
      if (signal?.aborted) throw new Error('Cancelled by user.');
      await obsService.request('SetCurrentProgramScene', { sceneName });
      await obsService.request('TriggerMediaInputAction', { inputName, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' });
      const mediaDuration = await this.waitForReplayMedia(inputName, signal);
      await obsService.request('TriggerMediaInputAction', { inputName, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE' });
      await obsService.request('SetMediaInputCursor', { inputName, mediaCursor: Math.max(0, mediaDuration - requiredSeconds * 1000) });
    } finally {
      unsubscribe();
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', abortListener);
      this.capturingDRS = false;
    }
  }

  getPresetReplayButtons(replayDurationSeconds: number, config: Partial<OBSReplayConfig> = {}): OBSReplayButton[] {
    const slowedReplayDurationMs = Math.ceil(Math.max(5, replayDurationSeconds) * 1000 * 100 / CRICKET_REPLAY_SPEED_PERCENT);
    const replaySteps = (prefix: string) => [
      { id: `${prefix}-save`, label: 'Save replay clip', action: 'replay_buffer_save' as const, delayMs: 0 },
      { id: `${prefix}-scene`, label: 'Show replay scene', action: 'scene_switch' as const, sceneName: config.replaySceneName || CRICKET_REPLAY_SCENE, delayMs: 800 },
      { id: `${prefix}-pause`, label: 'Pause replay after one pass', action: 'media_input_action' as const, inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE' as const, delayMs: slowedReplayDurationMs },
      { id: `${prefix}-return`, label: 'Return to live', action: 'scene_switch' as const, sceneName: config.liveSceneName || CRICKET_LIVE_SCENE, delayMs: 0 },
    ];
    const buttons: OBSReplayButton[] = [
      { id: 'cricket-preset-buffer-start', label: 'Start Replay Buffer', icon: '⏺', color: '#22c55e', action: 'replay_buffer_start', order: 0, enabled: true },
      { id: 'cricket-preset-replay-save', label: 'Save Replay', icon: '💾', color: '#f59e0b', action: 'replay_buffer_save', order: 1, enabled: true },
      { id: 'cricket-preset-switch-replay', label: 'Replay Scene', icon: '📺', color: '#2563eb', action: 'scene_switch', sceneName: CRICKET_REPLAY_SCENE, order: 2, enabled: true },
      { id: 'cricket-preset-switch-drs', label: 'DRS Review', icon: '🔍', color: '#f97316', action: 'drs_review', sceneName: 'Cricket - DRS', inputName: CRICKET_DRS_MEDIA_INPUT, order: 3, enabled: true },
      { id: 'cricket-preset-drs-play', label: 'DRS Play', icon: '▶', color: '#22c55e', action: 'media_input_action', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY', order: 7, enabled: true },
      { id: 'cricket-preset-drs-pause', label: 'DRS Pause', icon: '⏸', color: '#f59e0b', action: 'media_input_action', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE', order: 8, enabled: true },
      { id: 'cricket-preset-drs-restart', label: 'DRS Restart', icon: '↺', color: '#2563eb', action: 'media_input_action', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART', order: 9, enabled: true },
      { id: 'cricket-preset-drs-back-frame', label: '−1 Frame', icon: '◀|', color: '#64748b', action: 'media_input_seek', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaCursorOffset: -33, order: 10, enabled: true },
      { id: 'cricket-preset-drs-forward-frame', label: '+1 Frame', icon: '|▶', color: '#64748b', action: 'media_input_seek', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaCursorOffset: 33, order: 11, enabled: true },
      { id: 'cricket-preset-drs-back-second', label: '−1 Second', icon: '↶', color: '#64748b', action: 'media_input_seek', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaCursorOffset: -1000, order: 12, enabled: true },
      { id: 'cricket-preset-drs-forward-second', label: '+1 Second', icon: '↷', color: '#64748b', action: 'media_input_seek', inputName: CRICKET_REPLAY_MEDIA_INPUT, mediaCursorOffset: 1000, order: 13, enabled: true },
      { id: 'cricket-preset-instant-replay', label: 'Instant Replay', icon: '↩', color: '#3b82f6', action: 'series', returnToLiveSceneName: config.liveSceneName || CRICKET_LIVE_SCENE, order: 4, enabled: true, series: replaySteps('cricket-replay') },
      { id: 'cricket-preset-test-replay', label: 'Test Replay', icon: '🧪', color: '#14b8a6', action: 'series', returnToLiveSceneName: config.liveSceneName || CRICKET_LIVE_SCENE, order: 5, enabled: true, series: replaySteps('cricket-test-replay') },
      { id: 'cricket-preset-super-movement', label: 'Super Movements', icon: 'S', color: '#059669', action: 'series', returnToLiveSceneName: config.liveSceneName || CRICKET_LIVE_SCENE, order: 16, enabled: !!config.saveSuperMovements,
        series: replaySteps('cricket-super').map((step, index) => index === 0 ? { ...step, action: 'super_movement_save' as const, label: 'Save replay and Super Movement' } : step) },
      { id: 'cricket-preset-match-highlights', label: 'Match Highlights', icon: 'H', color: '#059669', action: 'scene_switch', sceneName: CRICKET_HIGHLIGHTS_SCENE, order: 17, enabled: !!config.matchHighlightsEnabled },
      { id: 'cricket-preset-buffer-stop', label: 'Stop Replay Buffer', icon: '⏹', color: '#ef4444', action: 'replay_buffer_stop', order: 6, enabled: true },
      { id: 'cricket-preset-go-live', label: 'Go Live', icon: 'LIVE', color: '#ef4444', action: 'scene_switch', sceneName: config.liveSceneName || CRICKET_LIVE_SCENE, order: 15, enabled: true },
      { id: 'cricket-preset-drs-live', label: 'Go Live', icon: 'LIVE', color: '#ef4444', action: 'scene_switch', sceneName: config.liveSceneName || CRICKET_LIVE_SCENE, dockView: 'drs', order: 14, enabled: true },
    ];
    return buttons.map(button => {
      if (button.id === 'cricket-preset-switch-drs') return {
        ...button, inputName: config.drsMediaInputName || CRICKET_DRS_MEDIA_INPUT,
        sceneName: config.drsSceneName || 'Cricket - DRS',
      };
      if (!button.id.startsWith('cricket-preset-drs-') || button.id.endsWith('-live')) return button;
      const frameDirection = button.id.endsWith('-back-frame') ? -1 : button.id.endsWith('-forward-frame') ? 1 : 0;
      const frames = Math.max(1, Math.min(120, Math.round(config.drsFrameStep || 1)));
      return {
        ...button, dockView: 'drs', inputName: config.drsMediaInputName || CRICKET_DRS_MEDIA_INPUT,
        ...(frameDirection ? {
          label: `${frameDirection < 0 ? 'Reverse' : 'Forward'} ${frames} frame${frames === 1 ? '' : 's'}`,
          mediaFrameOffset: frameDirection * frames, mediaFramesPerSecond: config.drsFramesPerSecond || 30,
        } : {}),
      };
    });
  }

  dispose(): void {
    this.replayEventUnsubscribe?.();
    this.replayEventUnsubscribe = null;
    if (this.replayRecoveryTimer) clearTimeout(this.replayRecoveryTimer);
    this.replayRecoveryTimer = undefined;
  }

  private async waitForReplayMedia(inputName: string, signal?: AbortSignal): Promise<number> {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (signal?.aborted) throw new Error('Cancelled by user.');
      const status = await obsService.request<{ mediaDuration: number | null }>('GetMediaInputStatus', { inputName });
      if (status.mediaDuration != null && status.mediaDuration > 0) return status.mediaDuration;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('OBS could not load the saved replay media. Check the replay source and output folder.');
  }

  private async playLatestReplay(inputName: string, filePath: string): Promise<void> {
    try {
      const inputSettings = inputName === CRICKET_REPLAY_VLC_INPUT
        ? { playlist: [{ value: filePath }], loop: false, shuffle: false }
        : { local_file: filePath, is_local_file: true, speed_percent: CRICKET_REPLAY_SPEED_PERCENT, loop: false, restart_on_activate: true, close_when_inactive: false };
      await obsService.request('SetInputSettings', { inputName, inputSettings, overlay: true });
      await obsService.request('TriggerMediaInputAction', {
        inputName,
        mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART',
      });
      const duration = await this.waitForReplayMedia(inputName);
      if (duration > this.normalReplaySeconds * 1000) {
        await obsService.request('SetMediaInputCursor', { inputName, mediaCursor: duration - this.normalReplaySeconds * 1000 });
      }
    } catch (error) {
      console.error('[OBS Replay] Could not load the latest replay into VLC:', error);
    }
  }
}

export const obsStreamingPresetService = new OBSStreamingPresetService();
