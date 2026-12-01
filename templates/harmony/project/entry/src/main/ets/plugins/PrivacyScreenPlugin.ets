import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { OkResult, PluginError } from './Shared';

export class CaptureState {
  captured: boolean = false;
}

export class PrivacyScreenPlugin {
  private context: common.UIAbilityContext;
  private emit: (event: string, data: Object) => void;
  constructor(context: common.UIAbilityContext, emit: (event: string, data: Object) => void) {
    this.context = context;
    this.emit = emit;
  }

  async setEnabled(enabled: boolean): Promise<Object> {
    let main: window.Window;
    try {
      main = await window.getLastWindow(this.context);
    } catch {
      throw new PluginError('FAILED', 'Unable to access the main window');
    }
    await main.setWindowPrivacyMode(enabled);
    // HarmonyOS exposes no screen-capture observer. Deliver the initial (uncaptured) state once so
    // listeners can render, and never claim a change that cannot be detected.
    const state = new CaptureState();
    state.captured = false;
    this.emit('captureChanged', state);
    return new OkResult();
  }
}
