import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { APP_INFO, MICROPHONE_ENABLED, RECORDING_ENABLED,
  CLIPBOARD_ENABLED, LOCAL_NOTIFICATIONS_ENABLED, SECURE_STORAGE_ENABLED, NETWORK_ENABLED,
  AUDIO_PLAYER_ENABLED, IMAGE_PICKER_ENABLED, GEOLOCATION_ENABLED, SCREEN_ENABLED,
  PRIVACY_SCREEN_ENABLED, FILE_SAVER_ENABLED } from '../generated/WebBundle';
import { PluginError } from '../plugins/Shared';
import { AppControlPlugin } from '../plugins/AppControlPlugin';
import { ClipboardPlugin } from '../plugins/ClipboardPlugin';
import { LocalNotificationsPlugin } from '../plugins/LocalNotificationsPlugin';
import { SecureStoragePlugin } from '../plugins/SecureStoragePlugin';
import { NetworkPlugin } from '../plugins/NetworkPlugin';
import { AudioPlayerPlugin } from '../plugins/AudioPlayerPlugin';
import { ImagePickerPlugin } from '../plugins/ImagePickerPlugin';
import { GeolocationPlugin } from '../plugins/GeolocationPlugin';
import { ScreenPlugin } from '../plugins/ScreenPlugin';
import { PrivacyScreenPlugin } from '../plugins/PrivacyScreenPlugin';
import { FileSaverPlugin } from '../plugins/FileSaverPlugin';
import { MicrophonePermission } from './MicrophonePermission';
import { RecordingLease } from './RecordingLease';
import { trustedUrl } from './WebPolicy';

class BridgeOptions {
  names: string[] = [];
  active: boolean = false;
  finishing: boolean = false;
  text: string = '';
  data: Object | null = null;
  mime: string = '';
  id: string = '';
  title: string = '';
  body: string = '';
  at: number = 0;
  key: string = '';
  value: string = '';
  url: string = '';
  source: string = '';
  limit: number = 0;
  mediaType: string = '';
  timeoutMs: number = 0;
  highAccuracy: boolean = true;
  enabled: boolean = false;
  orientation: string = '';
  name: string = '';
  positionMs: number = 0;
  volume: number = 0;
  headers: Record<string, string> | null = null;
  autoplay: boolean = false;
  loop: boolean = false;
}
class BridgeRequest {
  id: string = '';
  plugin: string = '';
  method: string = '';
  options: BridgeOptions = new BridgeOptions();
}
class BridgeError extends PluginError {
  constructor(code: string, message: string) { super(code, message); }
}
function toBridgeError(error: Error): BridgeError {
  if (error instanceof PluginError) return new BridgeError(error.code, error.message);
  return new BridgeError('NATIVE_ERROR', 'Harmony request failed');
}
interface ReplyError { code: string; message: string }
interface ReplyEnvelope { id: string; ok: boolean; data: Object | null; error: ReplyError | null }
interface InterruptionData { reason: string }
interface BridgeEvent { plugin: string; event: string; data: Object }
const OPENABLE_URL = /^(https?|tel|mailto):[^\s\x00-\x1f]+$/i;
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

export class HarmonyBridge {
  readonly microphone: MicrophonePermission;
  readonly recording: RecordingLease;
  readonly appControl: AppControlPlugin;
  readonly clipboard: ClipboardPlugin;
  readonly notifications: LocalNotificationsPlugin;
  readonly secureStorage: SecureStoragePlugin;
  readonly network: NetworkPlugin;
  readonly audio: AudioPlayerPlugin;
  readonly imagePicker: ImagePickerPlugin;
  readonly geolocation: GeolocationPlugin;
  readonly screen: ScreenPlugin;
  readonly privacyScreen: PrivacyScreenPlugin;
  readonly fileSaver: FileSaverPlugin;
  private queue: Promise<void> = Promise.resolve();
  private generation: number = 0;
  private disposed: boolean = false;
  private pending: Set<string> = new Set();
  private controller: webview.WebviewController;
  private cancellation = (info: backgroundTaskManager.ContinuousTaskCancelInfo): void => {
    if (!this.disposed && this.recording.cancelTask(info.id)) this.interrupt('background-task-cancelled');
  };
  constructor(context: common.UIAbilityContext, controller: webview.WebviewController) {
    this.controller = controller;
    this.microphone = new MicrophonePermission(context);
    this.recording = new RecordingLease(context);
    this.appControl = new AppControlPlugin(context);
    this.clipboard = new ClipboardPlugin();
    this.notifications = new LocalNotificationsPlugin(context);
    this.secureStorage = new SecureStoragePlugin(context);
    this.network = new NetworkPlugin((event: string, data: Object) => this.emitPlugin('Network', event, data));
    this.audio = new AudioPlayerPlugin((event: string, data: Object) => this.emitPlugin('AudioPlayer', event, data));
    this.imagePicker = new ImagePickerPlugin(context);
    this.geolocation = new GeolocationPlugin(context,
      (event: string, data: Object) => this.emitPlugin('Geolocation', event, data));
    this.screen = new ScreenPlugin(context);
    this.privacyScreen = new PrivacyScreenPlugin(context,
      (event: string, data: Object) => this.emitPlugin('PrivacyScreen', event, data));
    this.fileSaver = new FileSaverPlugin(context);
    if (RECORDING_ENABLED) backgroundTaskManager.on('continuousTaskCancel', this.cancellation);
    if (NETWORK_ENABLED) this.network.start();
  }
  currentGeneration(): number { return this.generation; }
  isCurrent(generation: number): boolean {
    try { return !this.disposed && generation === this.generation && trustedUrl(this.controller.getUrl()); }
    catch { return false; }
  }
  private trustedCaller(): boolean {
    try {
      return this.isCurrent(this.generation) && trustedUrl(this.controller.getLastJavascriptProxyCallingFrameUrl());
    } catch { return false; }
  }
  getInfo(): string { return this.trustedCaller() ? APP_INFO : ''; }

  postMessage(raw: string): void {
    if (!this.trustedCaller() || typeof raw !== 'string' || raw.length > 4096) return;
    let request: BridgeRequest;
    try { request = JSON.parse(raw) as BridgeRequest; } catch { return; }
    if (!request || typeof request.id !== 'string' || !/^hs-[A-Za-z0-9-]{1,90}$/.test(request.id)) return;
    const generation = this.generation;
    if (this.pending.size >= 64 || this.pending.has(request.id)) {
      this.reply(request.id, generation, false, null, new BridgeError('BUSY', 'Request limit or duplicate id'));
      return;
    }
    this.pending.add(request.id);
    this.handle(request, generation).then(data => { this.reply(request.id, generation, true, data); })
      .catch((error: Error) => { this.reply(request.id, generation, false, null, toBridgeError(error)); })
      .finally(() => { if (generation === this.generation) this.pending.delete(request.id); });
  }

  private async handle(request: BridgeRequest, generation: number): Promise<Object | null> {
    const envelopeKeys: string[] = ['id', 'plugin', 'method', 'options'];
    if (Object.keys(request).some((key: string) => !envelopeKeys.includes(key)) ||
      typeof request.plugin !== 'string' || typeof request.method !== 'string' ||
      !request.options || typeof request.options !== 'object' || Array.isArray(request.options)) {
      throw new BridgeError('INVALID_ARGUMENT', 'Invalid request envelope');
    }
    const options = request.options;
    if (request.plugin === 'App') {
      if (request.method === 'getInfo') {
        this.options(options, []);
        return JSON.parse(APP_INFO) as Object;
      }
      if (request.method === 'openUrl') {
        this.options(options, ['url']);
        this.requireText(options.url, 'url');
        if (!OPENABLE_URL.test(options.url)) {
          throw new BridgeError('INVALID_ARGUMENT', 'Only https, http, tel and mailto URLs can be opened');
        }
        return this.appControl.openUrl(options.url);
      }
      if (request.method === 'takePendingLinks') {
        this.options(options, []);
        return this.appControl.takePendingLinks();
      }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown App method');
    }
    if (request.plugin === 'Permissions') {
      if (!MICROPHONE_ENABLED) throw new BridgeError('UNSUPPORTED', 'Permissions plugin is disabled');
      if (request.method === 'openSettings') {
        this.options(options, []);
        await this.microphone.openSettings();
        return null;
      }
      if (request.method !== 'check' && request.method !== 'request') {
        throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown Permissions method');
      }
      this.options(options, ['names']);
      if (!Array.isArray(options.names) || options.names.length > 5 || options.names.some(name =>
        !['microphone', 'camera', 'notifications', 'photos', 'location'].includes(name))) {
        throw new BridgeError('INVALID_ARGUMENT', 'Invalid permission names');
      }
      if (request.method === 'request' && options.names.includes('microphone')) await this.microphone.request();
      return this.microphone.statuses();
    }
    if (request.plugin === 'WebRecording') {
      if (!RECORDING_ENABLED) throw new BridgeError('UNSUPPORTED', 'WebRecording plugin is disabled');
      if (request.method !== 'setState') throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown WebRecording method');
      this.options(options, ['active', 'finishing']);
      if (typeof options.active !== 'boolean' || typeof options.finishing !== 'boolean') {
        throw new BridgeError('INVALID_ARGUMENT', 'Recording state must contain two booleans');
      }
      if (options.active && this.microphone.status().microphone !== 'granted') {
        throw new BridgeError('PERMISSION_DENIED', 'Microphone permission is not granted');
      }
      const operation = this.queue.then(async () => {
        if (!this.isCurrent(generation)) throw new BridgeError('PAGE_CLOSED', 'Document changed');
        try { await this.recording.update(options.active, options.finishing); }
        catch {
          this.interrupt('lease-failed');
          throw new BridgeError('RECORDING_LEASE_FAILED', 'Unable to maintain recording lease');
        }
      });
      this.queue = operation.catch(() => {});
      await operation;
      return null;
    }
    if (request.plugin === 'Clipboard') {
      if (!CLIPBOARD_ENABLED) throw new BridgeError('UNSUPPORTED', 'Clipboard plugin is disabled');
      if (request.method === 'writeText') {
        this.options(options, ['text']);
        this.requireText(options.text, 'text');
        return this.clipboard.writeText(options.text);
      }
      if (request.method === 'readText') { this.options(options, []); return this.clipboard.readText(); }
      if (request.method === 'writeImage') {
        this.allowed(options, ['data', 'mime'], ['data']);
        const imageData = this.requireStringOption(options.data, 'data');
        const mime = options.mime === '' ? 'image/png' : options.mime;
        return this.clipboard.writeImage(imageData, mime);
      }
      if (request.method === 'readImage') { this.options(options, []); return this.clipboard.readImage(); }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown Clipboard method');
    }
    if (request.plugin === 'LocalNotifications') {
      if (!LOCAL_NOTIFICATIONS_ENABLED) throw new BridgeError('UNSUPPORTED', 'LocalNotifications plugin is disabled');
      if (request.method === 'request') { this.options(options, []); return this.notifications.request(); }
      if (request.method === 'schedule') {
        this.allowed(options, ['id', 'title', 'body', 'at', 'data'], ['id', 'title', 'body', 'at']);
        if (typeof options.id !== 'string' || !SAFE_ID.test(options.id)) {
          throw new BridgeError('INVALID_ARGUMENT', 'Invalid notification id');
        }
        this.requireText(options.title, 'title');
        if (typeof options.body !== 'string') throw new BridgeError('INVALID_ARGUMENT', 'Invalid body');
        if (!Number.isSafeInteger(options.at)) throw new BridgeError('INVALID_ARGUMENT', 'Invalid at');
        if (options.data !== null && (typeof options.data !== 'object' || Array.isArray(options.data))) {
          throw new BridgeError('INVALID_ARGUMENT', 'data must be an object');
        }
        return this.notifications.schedule(options.id, options.title, options.body, options.at, options.data);
      }
      if (request.method === 'cancel') {
        this.options(options, ['id']);
        this.requireText(options.id, 'id');
        return this.notifications.cancel(options.id);
      }
      if (request.method === 'cancelAll') { this.options(options, []); return this.notifications.cancelAll(); }
      if (request.method === 'list') { this.options(options, []); return this.notifications.list(); }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown LocalNotifications method');
    }
    if (request.plugin === 'SecureStorage') {
      if (!SECURE_STORAGE_ENABLED) throw new BridgeError('UNSUPPORTED', 'SecureStorage plugin is disabled');
      if (request.method === 'get') {
        this.options(options, ['key']);
        this.requireKey(options.key);
        return this.secureStorage.get(options.key);
      }
      if (request.method === 'set') {
        this.options(options, ['key', 'value']);
        this.requireKey(options.key);
        if (typeof options.value !== 'string') throw new BridgeError('INVALID_ARGUMENT', 'Invalid value');
        return this.secureStorage.set(options.key, options.value);
      }
      if (request.method === 'remove') {
        this.options(options, ['key']);
        this.requireKey(options.key);
        return this.secureStorage.remove(options.key);
      }
      if (request.method === 'clear') { this.options(options, []); return this.secureStorage.clear(); }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown SecureStorage method');
    }
    if (request.plugin === 'Network') {
      if (!NETWORK_ENABLED) throw new BridgeError('UNSUPPORTED', 'Network plugin is disabled');
      if (request.method !== 'getStatus') throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown Network method');
      this.options(options, []);
      return this.network.getStatus();
    }
    if (request.plugin === 'AudioPlayer') {
      if (!AUDIO_PLAYER_ENABLED) throw new BridgeError('UNSUPPORTED', 'AudioPlayer plugin is disabled');
      if (request.method === 'load') {
        this.allowed(options, ['url', 'headers', 'autoplay', 'loop'], ['url']);
        this.requireText(options.url, 'url');
        if (!/^https:\/\//.test(options.url)) throw new BridgeError('INVALID_ARGUMENT', 'Audio url must be https');
        // JSON.parse does not run class initializers, so optional fields are defaulted by key presence.
        const present: string[] = Object.keys(options);
        const hasHeaders: boolean = present.includes('headers');
        if (hasHeaders && options.headers !== null &&
          (typeof options.headers !== 'object' || Array.isArray(options.headers))) {
          throw new BridgeError('INVALID_ARGUMENT', 'headers must be an object');
        }
        const headers: Record<string, string> | null = hasHeaders ? options.headers : null;
        if (headers !== null) {
          for (const name of Object.keys(headers)) {
            if (typeof headers[name] !== 'string') {
              throw new BridgeError('INVALID_ARGUMENT', 'header values must be strings');
            }
          }
        }
        const hasAutoplay: boolean = present.includes('autoplay');
        if (hasAutoplay && typeof options.autoplay !== 'boolean') {
          throw new BridgeError('INVALID_ARGUMENT', 'autoplay and loop must be booleans');
        }
        const hasLoop: boolean = present.includes('loop');
        if (hasLoop && typeof options.loop !== 'boolean') {
          throw new BridgeError('INVALID_ARGUMENT', 'autoplay and loop must be booleans');
        }
        const autoplay: boolean = hasAutoplay ? options.autoplay : false;
        const loop: boolean = hasLoop ? options.loop : false;
        return this.audio.load(options.url, headers, autoplay, loop);
      }
      if (request.method === 'play' || request.method === 'pause' || request.method === 'stop') {
        this.options(options, ['id']);
        this.requireText(options.id, 'id');
        if (request.method === 'play') return this.audio.play(options.id);
        if (request.method === 'pause') return this.audio.pause(options.id);
        return this.audio.stop(options.id);
      }
      if (request.method === 'seek') {
        this.options(options, ['id', 'positionMs']);
        this.requireText(options.id, 'id');
        if (!Number.isSafeInteger(options.positionMs) || options.positionMs < 0) {
          throw new BridgeError('INVALID_ARGUMENT', 'Invalid positionMs');
        }
        return this.audio.seek(options.id, options.positionMs);
      }
      if (request.method === 'setVolume') {
        this.options(options, ['id', 'volume']);
        this.requireText(options.id, 'id');
        if (typeof options.volume !== 'number') throw new BridgeError('INVALID_ARGUMENT', 'Invalid volume');
        return this.audio.setVolume(options.id, options.volume);
      }
      if (request.method === 'getStatus') {
        this.options(options, ['id']);
        this.requireText(options.id, 'id');
        return this.audio.getStatus(options.id);
      }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown AudioPlayer method');
    }
    if (request.plugin === 'ImagePicker') {
      if (!IMAGE_PICKER_ENABLED) throw new BridgeError('UNSUPPORTED', 'ImagePicker plugin is disabled');
      if (request.method !== 'pick') throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown ImagePicker method');
      this.allowed(options, ['source', 'limit', 'mediaType'], []);
      const keys = Object.keys(options);
      const source = keys.includes('source') ? options.source : 'library';
      const limit = keys.includes('limit') ? options.limit : 1;
      const mediaType = keys.includes('mediaType') ? options.mediaType : 'image';
      if (typeof source !== 'string' || typeof mediaType !== 'string' || !Number.isSafeInteger(limit)) {
        throw new BridgeError('INVALID_ARGUMENT', 'Invalid picker options');
      }
      return this.imagePicker.pick(source, limit, mediaType);
    }
    if (request.plugin === 'Geolocation') {
      if (!GEOLOCATION_ENABLED) throw new BridgeError('UNSUPPORTED', 'Geolocation plugin is disabled');
      if (request.method === 'getCurrent') {
        this.allowed(options, ['timeoutMs', 'highAccuracy'], []);
        const keys = Object.keys(options);
        const timeoutMs = keys.includes('timeoutMs') ? options.timeoutMs : 10000;
        const highAccuracy = keys.includes('highAccuracy') ? options.highAccuracy : true;
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
          throw new BridgeError('INVALID_ARGUMENT', 'timeoutMs must be between 1000 and 60000');
        }
        if (typeof highAccuracy !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'Invalid highAccuracy');
        return this.geolocation.getCurrent(timeoutMs, highAccuracy);
      }
      if (request.method === 'watch') { this.options(options, []); return this.geolocation.watch(); }
      if (request.method === 'clearWatch') {
        this.options(options, ['id']);
        this.requireText(options.id, 'id');
        return this.geolocation.clearWatch(options.id);
      }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown Geolocation method');
    }
    if (request.plugin === 'Screen') {
      if (!SCREEN_ENABLED) throw new BridgeError('UNSUPPORTED', 'Screen plugin is disabled');
      if (request.method === 'setKeepAwake') {
        this.options(options, ['enabled']);
        if (typeof options.enabled !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'Invalid enabled');
        return this.screen.setKeepAwake(options.enabled);
      }
      if (request.method === 'setOrientation') {
        this.options(options, ['orientation']);
        if (options.orientation !== 'portrait' && options.orientation !== 'landscape' && options.orientation !== 'auto') {
          throw new BridgeError('INVALID_ARGUMENT', 'Invalid orientation');
        }
        return this.screen.setOrientation(options.orientation);
      }
      if (request.method === 'setFullscreen') {
        this.options(options, ['enabled']);
        if (typeof options.enabled !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'Invalid enabled');
        return this.screen.setFullscreen(options.enabled);
      }
      throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown Screen method');
    }
    if (request.plugin === 'PrivacyScreen') {
      if (!PRIVACY_SCREEN_ENABLED) throw new BridgeError('UNSUPPORTED', 'PrivacyScreen plugin is disabled');
      if (request.method !== 'setEnabled') throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown PrivacyScreen method');
      this.options(options, ['enabled']);
      if (typeof options.enabled !== 'boolean') throw new BridgeError('INVALID_ARGUMENT', 'Invalid enabled');
      return this.privacyScreen.setEnabled(options.enabled);
    }
    if (request.plugin === 'FileSaver') {
      if (!FILE_SAVER_ENABLED) throw new BridgeError('UNSUPPORTED', 'FileSaver plugin is disabled');
      if (request.method !== 'save') throw new BridgeError('UNSUPPORTED_METHOD', 'Unknown FileSaver method');
      this.options(options, ['name', 'mime', 'data']);
      this.requireText(options.name, 'name');
      if (typeof options.mime !== 'string') throw new BridgeError('INVALID_ARGUMENT', 'Invalid mime');
      const fileData = this.requireStringOption(options.data, 'data');
      return this.fileSaver.save(options.name, options.mime, fileData);
    }
    throw new BridgeError('UNSUPPORTED_PLUGIN', 'Unknown plugin');
  }
  private options(value: BridgeOptions, allowed: string[]): void {
    const keys = Object.keys(value);
    if (keys.length !== allowed.length || keys.some(key => !allowed.includes(key))) {
      throw new BridgeError('INVALID_ARGUMENT', 'Invalid method options');
    }
  }
  private allowed(value: BridgeOptions, allowed: string[], required: string[]): void {
    const keys = Object.keys(value);
    if (keys.some(key => !allowed.includes(key)) || required.some(key => !keys.includes(key))) {
      throw new BridgeError('INVALID_ARGUMENT', 'Invalid method options');
    }
  }
  private requireText(value: string, name: string): void {
    if (typeof value !== 'string' || value.length === 0) {
      throw new BridgeError('INVALID_ARGUMENT', `Invalid ${name}`);
    }
  }
  private requireKey(value: string): void {
    if (typeof value !== 'string' || value.length < 1 || value.length > 128) {
      throw new BridgeError('INVALID_ARGUMENT', 'key must be 1-128 characters');
    }
  }
  private requireStringOption(value: Object | null, name: string): string {
    if (typeof value !== 'string' || value.length === 0) {
      throw new BridgeError('INVALID_ARGUMENT', `Invalid ${name}`);
    }
    return value;
  }
  private reply(id: string, generation: number, ok: boolean, data: Object | null, failure?: BridgeError): void {
    if (!this.isCurrent(generation)) return;
    let error: ReplyError | null = null;
    if (!ok) {
      const cause = failure ?? new BridgeError('NATIVE_ERROR', 'Harmony request failed');
      error = { code: cause.code, message: cause.message };
    }
    const envelope: ReplyEnvelope = { id: id, ok: ok, data: data, error: error };
    this.emitResponse(envelope);
  }
  private emitResponse(envelope: ReplyEnvelope): void {
    if (!this.isCurrent(this.generation)) return;
    try { this.controller.runJavaScript(`window.dispatchEvent(new CustomEvent('appshell:response',{detail:${JSON.stringify(envelope)}}))`).catch(() => {}); }
    catch { /* Renderer is gone; lifecycle invalidation releases its lease. */ }
  }
  private emitPlugin(plugin: string, event: string, data: Object): void {
    const envelope: BridgeEvent = { plugin: plugin, event: event, data: data };
    this.emitEvent(envelope);
  }
  private emitEvent(envelope: BridgeEvent): void {
    if (!this.isCurrent(this.generation)) return;
    try { this.controller.runJavaScript(`window.dispatchEvent(new CustomEvent('appshell:event',{detail:${JSON.stringify(envelope)}}))`).catch(() => {}); }
    catch { /* Renderer is gone; lifecycle invalidation releases its lease. */ }
  }

  captureChanged(state: MicrophoneCaptureState): void {
    if (!RECORDING_ENABLED) return;
    if (state !== MicrophoneCaptureState.ACTIVE && this.recording.active) {
      this.interrupt('capture-stopped');
      return;
    }
    const generation = this.generation;
    this.queue = this.queue.then(async () => {
      if (this.isCurrent(generation)) await this.recording.setCapturing(state === MicrophoneCaptureState.ACTIVE);
    }).catch(() => { if (this.isCurrent(generation)) this.interrupt('lease-failed'); });
  }
  private stopMicrophone(): void {
    try { this.controller.stopMicrophone(); } catch { /* Renderer may already have exited. */ }
  }
  private interrupt(reason: string): void {
    this.recording.invalidate();
    this.stopMicrophone();
    this.queue = this.queue.then(() => this.recording.release()).catch(() => {});
    const data: InterruptionData = { reason: reason };
    this.emitPlugin('WebRecording', 'interrupted', data);
  }
  background(): void {
    this.recording.setForeground(false);
    if (this.recording.active && !this.recording.hasRecordingTask()) this.interrupt('background-without-lease');
  }
  foreground(): void {
    this.recording.setForeground(true);
    if (this.recording.active && this.microphone.status().microphone !== 'granted') this.interrupt('permission-revoked');
  }
  pageChanged(): void {
    this.generation++;
    this.pending.clear();
    this.recording.invalidate();
    this.stopMicrophone();
    this.queue = this.queue.then(() => this.recording.release()).catch(() => {});
    this.geolocation.stopAll();
    this.audio.releaseAll().catch(() => {});
  }
  dispose(): void {
    this.disposed = true;
    if (RECORDING_ENABLED) backgroundTaskManager.off('continuousTaskCancel', this.cancellation);
    this.network.stop();
    this.pageChanged();
  }
}
