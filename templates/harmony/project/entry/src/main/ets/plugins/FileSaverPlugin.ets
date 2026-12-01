import { common } from '@kit.AbilityKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { PluginError, decodeBase64, requireText } from './Shared';

export class SavedPath {
  path: string = '';
}

export class FileSaverPlugin {
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async save(name: string, mime: string, data: string): Promise<Object> {
    requireText(name, 'name');
    const safeName = name.replace(/[\\/\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '').slice(0, 180);
    if (safeName.length === 0) throw new PluginError('INVALID_ARGUMENT', 'Invalid name');
    if (typeof mime !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Invalid mime');
    const buffer = decodeBase64(data);
    let destinations: string[] = [];
    try {
      const options: picker.DocumentSaveOptions = { newFileNames: [safeName] };
      destinations = await new picker.DocumentViewPicker(this.context).save(options);
    } catch {
      throw new PluginError('CANCELLED', 'User cancelled the save dialog');
    }
    if (destinations.length === 0) throw new PluginError('CANCELLED', 'User cancelled the save dialog');
    const target = destinations[0];
    let handle: fileIo.File | null = null;
    try {
      handle = fileIo.openSync(target, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
      if (buffer.byteLength > 0) fileIo.writeSync(handle.fd, buffer);
    } catch {
      throw new PluginError('FAILED', 'Unable to write the selected file');
    } finally {
      if (handle !== null) {
        try { fileIo.closeSync(handle); } catch { /* Already closed. */ }
      }
    }
    const result = new SavedPath();
    result.path = target;
    return result;
  }
}
