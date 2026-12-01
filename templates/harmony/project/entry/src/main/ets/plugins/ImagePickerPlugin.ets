import { common } from '@kit.AbilityKit';
import { camera, cameraPicker } from '@kit.CameraKit';
import { fileIo } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { PluginError, encodeBase64, fileNameOf, mimeFor } from './Shared';

export class PickedFile {
  name: string = '';
  mime: string = '';
  size: number = 0;
  data: string = '';
}

export class PickedFiles {
  files: PickedFile[] = [];
}

export class ImagePickerPlugin {
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private async read(uri: string): Promise<PickedFile> {
    const file = new PickedFile();
    file.name = fileNameOf(uri);
    file.mime = mimeFor(file.name);
    let handle: fileIo.File | null = null;
    try {
      handle = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      const stat = fileIo.statSync(handle.fd);
      const buffer = new ArrayBuffer(stat.size);
      if (stat.size > 0) fileIo.readSync(handle.fd, buffer);
      file.size = stat.size;
      file.data = encodeBase64(buffer);
    } catch {
      throw new PluginError('FAILED', 'Unable to read the selected file');
    } finally {
      if (handle !== null) {
        try { fileIo.closeSync(handle); } catch { /* Already closed. */ }
      }
    }
    return file;
  }

  async pick(source: string, limit: number, mediaType: string): Promise<Object> {
    if (source !== 'library' && source !== 'camera') throw new PluginError('INVALID_ARGUMENT', 'Invalid source');
    if (mediaType !== 'image' && mediaType !== 'video' && mediaType !== 'any') {
      throw new PluginError('INVALID_ARGUMENT', 'Invalid mediaType');
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 9) {
      throw new PluginError('INVALID_ARGUMENT', 'limit must be between 1 and 9');
    }
    if (source === 'camera' && limit !== 1) {
      throw new PluginError('INVALID_ARGUMENT', 'Camera capture allows exactly one file');
    }
    const uris: string[] = [];
    if (source === 'camera') {
      if (mediaType === 'video') throw new PluginError('INVALID_ARGUMENT', 'Camera capture only supports photos');
      try {
        const profile: cameraPicker.PickerProfile = {
          cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK,
        };
        const result = await cameraPicker.pick(this.context, [cameraPicker.PickerMediaType.PHOTO], profile);
        if (result.resultCode === 0 && result.resultUri.length > 0) uris.push(result.resultUri);
      } catch {
        // Cancelling the system camera is an empty selection, matching the shared contract.
      }
    } else {
      try {
        const options = new photoAccessHelper.PhotoSelectOptions();
        if (mediaType === 'video') options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.VIDEO_TYPE;
        else if (mediaType === 'any') options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE;
        else options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
        options.maxSelectNumber = limit;
        const selection = await new photoAccessHelper.PhotoViewPicker().select(options);
        for (const uri of selection.photoUris) uris.push(uri);
      } catch {
        // Cancelling the picker is an empty selection.
      }
    }
    const result = new PickedFiles();
    for (const uri of uris) result.files.push(await this.read(uri));
    return result;
  }
}
