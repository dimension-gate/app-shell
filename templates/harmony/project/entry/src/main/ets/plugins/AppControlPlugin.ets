import { common, Want } from '@kit.AbilityKit';
import { PluginError, requireText } from './Shared';

export class OpenedResult {
  opened: boolean = true;
}

export class PendingLinks {
  links: Object[] = [];
}

const OPENABLE = /^(https?|tel|mailto):[^\s\x00-\x1f]+$/i;

/** Core AppControl extension for HarmonyOS. `share` is intentionally not registered on this platform. */
export class AppControlPlugin {
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async openUrl(url: string): Promise<Object> {
    requireText(url, 'url');
    if (!OPENABLE.test(url)) throw new PluginError('INVALID_ARGUMENT', 'Only https, http, tel and mailto URLs can be opened');
    const want: Want = {
      action: url.toLowerCase().startsWith('tel:') ? 'ohos.want.action.dial' : 'ohos.want.action.viewData',
      uri: url,
    };
    try {
      await this.context.startAbility(want);
    } catch {
      throw new PluginError('FAILED', 'Unable to open URL');
    }
    return new OpenedResult();
  }

  // HarmonyOS deep links are not wired into this template yet; the shared contract still returns an empty list.
  takePendingLinks(): Object {
    return new PendingLinks();
  }
}
