'use strict'
// 通用能力组 clipboard（桌面）：读写系统剪贴板的文本与图片。插件名 Clipboard，与手机端同名同形。
// 方法：writeText({text}) / readText() / writeImage({data,mime}) / readImage()。

const MAX_TEXT = 1_000_000
const MIME = /^image\/(png|jpeg|jpg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon)$/i

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

/** 去掉 data URL 前缀，只留 base64；格式不对按 INVALID_ARGUMENT。 */
function base64Of(value) {
  if (typeof value !== 'string' || !value) fail('INVALID_ARGUMENT', 'data 必须是 base64 字符串')
  const text = value.replace(/\s+/g, '')
  const payload = /^data:[^,]*;base64,/.test(text) ? text.slice(text.indexOf(',') + 1) : text
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) fail('INVALID_ARGUMENT', 'data 不是合法的 base64')
  return payload
}

/**
 * @param {{ electron: typeof import('electron') }} deps
 */
function createClipboard(deps) {
  const { clipboard, nativeImage } = deps.electron

  return {
    register(guard) {
      guard.handle('appshell:clipboard:writeText', async ({ text }) => {
        if (typeof text !== 'string') fail('INVALID_ARGUMENT', 'text 必须是字符串')
        if (text.length > MAX_TEXT) fail('INVALID_ARGUMENT', `text 最多 ${MAX_TEXT} 个字符`)
        clipboard.writeText(text)
        return { ok: true }
      })
      guard.handle('appshell:clipboard:readText', async () => ({ text: clipboard.readText() || '' }))
      guard.handle('appshell:clipboard:writeImage', async ({ data, mime }) => {
        const type = mime ?? 'image/png'
        if (typeof type !== 'string' || !MIME.test(type)) fail('INVALID_ARGUMENT', 'mime 必须是 image/* 类型')
        const image = nativeImage.createFromBuffer(Buffer.from(base64Of(data), 'base64'))
        if (image.isEmpty()) fail('INVALID_ARGUMENT', 'data 不是可识别的图片')
        clipboard.writeImage(image)
        return { ok: true }
      })
      guard.handle('appshell:clipboard:readImage', async () => {
        const image = clipboard.readImage()
        if (image.isEmpty()) return { data: null, mime: null }
        return { data: image.toPNG().toString('base64'), mime: 'image/png' }
      })
    },
  }
}

module.exports = { createClipboard }
