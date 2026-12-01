import { pasteboard } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import { OkResult, PluginError, decodeBase64, encodeBase64 } from './Shared';

export class ClipboardText {
  text: string = '';
}

export class ClipboardImage {
  data: string | null = null;
  mime: string | null = null;
}

export class ClipboardPlugin {
  async writeText(text: string): Promise<Object> {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    await pasteboard.getSystemPasteboard().setData(data);
    return new OkResult();
  }

  async readText(): Promise<Object> {
    const result = new ClipboardText();
    try {
      result.text = (await pasteboard.getSystemPasteboard().getData()).getPrimaryText();
    } catch {
      result.text = '';
    }
    return result;
  }

  async writeImage(data: string, mime: string): Promise<Object> {
    const buffer = decodeBase64(data);
    let pixelMap: image.PixelMap;
    try {
      const source = image.createImageSource(buffer);
      pixelMap = await source.createPixelMap();
      await source.release();
    } catch {
      throw new PluginError('INVALID_ARGUMENT', 'Image data could not be decoded');
    }
    const pasteData = pasteboard.createData(pasteboard.MIMETYPE_PIXELMAP, pixelMap);
    await pasteboard.getSystemPasteboard().setData(pasteData);
    return new OkResult();
  }

  async readImage(): Promise<Object> {
    const result = new ClipboardImage();
    let pixelMap: image.PixelMap;
    try {
      const pasteData: pasteboard.PasteData = await pasteboard.getSystemPasteboard().getData();
      pixelMap = pasteData.getPrimaryPixelMap();
    } catch {
      return result;
    }
    try {
      const packer = image.createImagePacker();
      const option: image.PackingOption = { format: 'image/png', quality: 100 };
      const buffer = await packer.packing(pixelMap, option);
      result.data = encodeBase64(buffer);
      result.mime = 'image/png';
    } catch {
      return result;
    } finally {
      try { await pixelMap.release(); } catch { /* Optional cleanup. */ }
    }
    return result;
  }
}
