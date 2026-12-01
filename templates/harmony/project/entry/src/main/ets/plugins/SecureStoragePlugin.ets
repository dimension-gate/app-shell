import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { OkResult, PluginError, requireSafeKey } from './Shared';

export class StorageValue {
  value: string | null = null;
}

const STORE = 'appshell-secure-storage';

// Values live in the app sandbox preferences file. They are not hardware-encrypted on HarmonyOS;
// this is the platform-honest equivalent of a keyed store, not a Keychain.
export class SecureStoragePlugin {
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private store(): preferences.Preferences {
    return preferences.getPreferencesSync(this.context, { name: STORE });
  }

  async get(key: string): Promise<Object> {
    requireSafeKey(key);
    const result = new StorageValue();
    const store = this.store();
    if (store.hasSync(key)) {
      const raw = store.getSync(key, '') as string;
      result.value = typeof raw === 'string' ? raw : null;
    }
    return result;
  }

  async set(key: string, value: string): Promise<Object> {
    requireSafeKey(key);
    if (typeof value !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Invalid value');
    const store = this.store();
    store.putSync(key, value);
    await store.flush();
    return new OkResult();
  }

  async remove(key: string): Promise<Object> {
    requireSafeKey(key);
    const store = this.store();
    store.deleteSync(key);
    await store.flush();
    return new OkResult();
  }

  async clear(): Promise<Object> {
    const store = this.store();
    await store.clear();
    return new OkResult();
  }
}
