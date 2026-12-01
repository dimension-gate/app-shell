import { BusinessError } from '@kit.BasicServicesKit';
import { media } from '@kit.MediaKit';
import { OkResult, PluginError } from './Shared';

export class AudioLoaded {
  id: string = '';
}

export class AudioStatusResult {
  state: string = 'idle';
  positionMs: number = 0;
  durationMs: number = 0;
  error: string = '';
}

class AudioEntry {
  id: string = '';
  url: string = '';
  player: media.AVPlayer | null = null;
  state: string = 'idle';
  positionMs: number = 0;
  durationMs: number = 0;
  error: string = '';
}

const MAX_INSTANCES = 4;

export class AudioPlayerPlugin {
  private emit: (event: string, data: Object) => void;
  private players: Map<string, AudioEntry> = new Map();
  private sequence: number = 0;

  constructor(emit: (event: string, data: Object) => void) {
    this.emit = emit;
  }

  private find(id: string): AudioEntry {
    const entry = this.players.get(id);
    if (!entry || entry.player === null) throw new PluginError('INVALID_ARGUMENT', 'Unknown audio id');
    return entry;
  }

  private statusOf(entry: AudioEntry): AudioStatusResult {
    const result = new AudioStatusResult();
    result.state = entry.state;
    result.positionMs = entry.positionMs;
    result.durationMs = entry.durationMs;
    result.error = entry.error;
    return result;
  }

  private emitStatus(entry: AudioEntry): void {
    this.emit('status', this.statusOf(entry));
  }

  private bind(entry: AudioEntry): void {
    const player = entry.player;
    if (player === null) return;
    player.on('stateChange', (state: media.AVPlayerState) => {
      switch (state) {
        case 'initialized': entry.state = 'loading'; break;
        case 'prepared': entry.state = 'idle'; entry.durationMs = player.duration; break;
        case 'playing': entry.state = 'playing'; break;
        case 'paused': entry.state = 'paused'; break;
        case 'completed': entry.state = 'ended'; break;
        case 'stopped':
        case 'released': entry.state = 'idle'; break;
        case 'error': entry.state = 'error'; break;
        default: entry.state = 'idle'; break;
      }
      this.emitStatus(entry);
    });
    player.on('timeUpdate', (time: number) => {
      entry.positionMs = time;
      if (player.duration > 0) entry.durationMs = player.duration;
      this.emitStatus(entry);
    });
    player.on('error', (error: BusinessError) => {
      entry.state = 'error';
      entry.error = error.message;
      this.emitStatus(entry);
    });
  }

  async load(url: string, headers: Record<string, string> | null, autoplay: boolean, loop: boolean): Promise<Object> {
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) {
      throw new PluginError('INVALID_ARGUMENT', 'Audio url must be https');
    }
    if (this.players.size >= MAX_INSTANCES) {
      throw new PluginError('INVALID_ARGUMENT', 'At most 4 audio instances are allowed');
    }
    let player: media.AVPlayer;
    try {
      player = await media.createAVPlayer();
    } catch {
      throw new PluginError('FAILED', 'Unable to create audio player');
    }
    const entry = new AudioEntry();
    entry.id = `audio-${++this.sequence}`;
    entry.url = url;
    entry.player = player;
    entry.state = 'loading';
    this.players.set(entry.id, entry);
    this.bind(entry);
    try {
      let source: media.MediaSource;
      if (headers !== null && Object.keys(headers).length > 0) {
        source = media.createMediaSourceWithUrl(url, headers);
      } else {
        source = media.createMediaSourceWithUrl(url);
      }
      await player.setMediaSource(source);
      await player.prepare();
      if (loop) player.loop = true;
    } catch {
      entry.state = 'error';
      entry.error = 'Unable to load audio source';
      this.emitStatus(entry);
      throw new PluginError('FAILED', entry.error);
    }
    if (autoplay) {
      try { await player.play(); } catch { /* Status events report the failure. */ }
    }
    const result = new AudioLoaded();
    result.id = entry.id;
    return result;
  }

  async play(id: string): Promise<Object> {
    await this.find(id).player?.play();
    return new OkResult();
  }

  async pause(id: string): Promise<Object> {
    await this.find(id).player?.pause();
    return new OkResult();
  }

  async seek(id: string, positionMs: number): Promise<Object> {
    const entry = this.find(id);
    if (!Number.isSafeInteger(positionMs) || positionMs < 0) {
      throw new PluginError('INVALID_ARGUMENT', 'Invalid positionMs');
    }
    await entry.player?.seek(positionMs);
    entry.positionMs = positionMs;
    return new OkResult();
  }

  async stop(id: string): Promise<Object> {
    const entry = this.find(id);
    await entry.player?.stop();
    entry.positionMs = 0;
    return new OkResult();
  }

  async setVolume(id: string, volume: number): Promise<Object> {
    const entry = this.find(id);
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new PluginError('INVALID_ARGUMENT', 'volume must be between 0 and 1');
    }
    entry.player?.setVolume(volume);
    return new OkResult();
  }

  async getStatus(id: string): Promise<Object> {
    return this.statusOf(this.find(id));
  }

  async releaseAll(): Promise<void> {
    for (const entry of this.players.values()) {
      const player = entry.player;
      if (player === null) continue;
      try { await player.release(); } catch { /* Renderer may already be gone. */ }
    }
    this.players.clear();
  }
}
