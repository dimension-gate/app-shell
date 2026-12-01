import { abilityAccessCtrl, bundleManager, common } from '@kit.AbilityKit';
import { geoLocationManager } from '@kit.LocationKit';
import { OkResult, PluginError } from './Shared';

export class PositionResult {
  latitude: number = 0;
  longitude: number = 0;
  accuracy: number = 0;
  altitude: number | null = null;
  timestamp: number = 0;
}

export class WatchPositionResult extends PositionResult {
  id: string = '';
}

export class WatchStarted {
  id: string = '';
}

class WatchEntry {
  id: string = '';
  callback: ((location: geoLocationManager.Location) => void) | null = null;
}

export class GeolocationPlugin {
  private context: common.UIAbilityContext;
  private emit: (event: string, data: Object) => void;
  private watches: Map<string, WatchEntry> = new Map();
  private sequence: number = 0;

  constructor(context: common.UIAbilityContext, emit: (event: string, data: Object) => void) {
    this.context = context;
    this.emit = emit;
  }

  private granted(): boolean {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
      return abilityAccessCtrl.createAtManager().checkAccessTokenSync(info.appInfo.accessTokenId,
        'ohos.permission.LOCATION') === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
    } catch {
      return false;
    }
  }

  private fill(location: geoLocationManager.Location): PositionResult {
    const result = new PositionResult();
    result.latitude = location.latitude;
    result.longitude = location.longitude;
    result.accuracy = location.accuracy;
    result.altitude = typeof location.altitude === 'number' ? location.altitude : null;
    result.timestamp = Date.now();
    return result;
  }

  async getCurrent(timeoutMs: number, highAccuracy: boolean): Promise<Object> {
    if (!this.granted()) throw new PluginError('PERMISSION_DENIED', 'Location permission is not granted');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
      throw new PluginError('INVALID_ARGUMENT', 'timeoutMs must be between 1000 and 60000');
    }
    const request: geoLocationManager.CurrentLocationRequest = {
      priority: highAccuracy ? geoLocationManager.LocationRequestPriority.FIRST_FIX
        : geoLocationManager.LocationRequestPriority.ACCURACY,
      scenario: geoLocationManager.LocationRequestScenario.UNSET,
      timeoutMs: timeoutMs,
    };
    try {
      return this.fill(await geoLocationManager.getCurrentLocation(request));
    } catch {
      throw new PluginError('FAILED', 'Unable to get current location');
    }
  }

  watch(): Object {
    if (!this.granted()) throw new PluginError('PERMISSION_DENIED', 'Location permission is not granted');
    const id = `geo-${++this.sequence}`;
    const entry = new WatchEntry();
    entry.id = id;
    const callback = (location: geoLocationManager.Location): void => {
      if (!this.watches.has(id)) return;
      const update = new WatchPositionResult();
      const position = this.fill(location);
      update.id = id;
      update.latitude = position.latitude;
      update.longitude = position.longitude;
      update.accuracy = position.accuracy;
      update.altitude = position.altitude;
      update.timestamp = position.timestamp;
      this.emit('position', update);
    };
    entry.callback = callback;
    const request: geoLocationManager.LocationRequest = {
      priority: geoLocationManager.LocationRequestPriority.FIRST_FIX,
      scenario: geoLocationManager.LocationRequestScenario.UNSET,
      timeInterval: 1,
    };
    geoLocationManager.on('locationChange', request, callback);
    this.watches.set(id, entry);
    const result = new WatchStarted();
    result.id = id;
    return result;
  }

  clearWatch(id: string): Object {
    const entry = this.watches.get(id);
    const callback = entry?.callback;
    if (callback) {
      try { geoLocationManager.off('locationChange', callback); } catch { /* Already detached. */ }
    }
    this.watches.delete(id);
    return new OkResult();
  }

  stopAll(): void {
    const ids: string[] = [];
    this.watches.forEach((value: WatchEntry, key: string) => { ids.push(key); });
    for (const id of ids) this.clearWatch(id);
  }
}
