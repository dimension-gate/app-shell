import { util } from '@kit.ArkTS';

/** Error carrying the shared plugin error code (INVALID_ARGUMENT / PERMISSION_DENIED / CANCELLED / FAILED ...). */
export class PluginError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class OkResult {
  ok: boolean = true;
}

export function requireText(value: string, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new PluginError('INVALID_ARGUMENT', `Invalid ${name}`);
  }
  return value;
}

const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

export function requireId(value: string, name: string): string {
  requireText(value, name);
  if (!SAFE_ID.test(value)) throw new PluginError('INVALID_ARGUMENT', `Invalid ${name}`);
  return value;
}

export function requireSafeKey(value: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) {
    throw new PluginError('INVALID_ARGUMENT', 'key must be 1-128 characters');
  }
  return value;
}

export function decodeBase64(value: string): ArrayBuffer {
  if (typeof value !== 'string' || value.length === 0) throw new PluginError('INVALID_ARGUMENT', 'Invalid base64 data');
  try {
    const bytes = new util.Base64Helper().decodeSync(value);
    return bytes.buffer as ArrayBuffer;
  } catch {
    throw new PluginError('INVALID_ARGUMENT', 'Invalid base64 data');
  }
}

export function encodeBase64(buffer: ArrayBuffer): string {
  return new util.Base64Helper().encodeToStringSync(new Uint8Array(buffer));
}

export function mimeFor(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  switch (name.slice(dot + 1).toLowerCase()) {
    case 'png': return 'image/png';
    case 'jpg': return 'image/jpeg';
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'heic': return 'image/heic';
    case 'heif': return 'image/heif';
    case 'bmp': return 'image/bmp';
    case 'mp4': return 'video/mp4';
    case 'mov': return 'video/quicktime';
    case 'm4v': return 'video/x-m4v';
    case 'webm': return 'video/webm';
    default: return 'application/octet-stream';
  }
}

export function fileNameOf(uri: string): string {
  const slash = uri.lastIndexOf('/');
  const raw = slash >= 0 ? uri.slice(slash + 1) : uri;
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* Keep the raw name. */ }
  const cleaned = decoded.replace(/[\\/\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '').slice(0, 180);
  return cleaned.length > 0 ? cleaned : 'file';
}
