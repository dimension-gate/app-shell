import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { OkResult, PluginError } from './Shared';

export class ScreenPlugin {
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private async mainWindow(): Promise<window.Window> {
    try {
      return await window.getLastWindow(this.context);
    } catch {
      throw new PluginError('FAILED', 'Unable to access the main window');
    }
  }

  async setKeepAwake(enabled: boolean): Promise<Object> {
    const main = await this.mainWindow();
    await main.setWindowKeepScreenOn(enabled);
    return new OkResult();
  }

  async setOrientation(orientation: string): Promise<Object> {
    let value: window.Orientation;
    if (orientation === 'portrait') value = window.Orientation.PORTRAIT;
    else if (orientation === 'landscape') value = window.Orientation.LANDSCAPE;
    else if (orientation === 'auto') value = window.Orientation.AUTO_ROTATION;
    else throw new PluginError('INVALID_ARGUMENT', 'Invalid orientation');
    const main = await this.mainWindow();
    await main.setPreferredOrientation(value);
    return new OkResult();
  }

  async setFullscreen(enabled: boolean): Promise<Object> {
    const main = await this.mainWindow();
    await main.setWindowLayoutFullScreen(enabled);
    return new OkResult();
  }
}
