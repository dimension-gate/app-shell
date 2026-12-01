'use strict'
// 通用能力组 imagePicker（桌面）：dialog.showOpenDialog 选文件，读成 base64 返回。
// 桌面只有文件选择（source:'library'）；没有直接调摄像头的系统对话框，source:'camera' 按 UNSUPPORTED 拒绝。

const fs = require('node:fs')
const path = require('node:path')

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff']
const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
}

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

/**
 * @param {{ electron: typeof import('electron'),
 *   mainWindow: () => import('electron').BrowserWindow | null }} deps
 */
function createImagePicker(deps) {
  const { dialog } = deps.electron

  async function pick(raw) {
    const options = raw ?? {}
    const source = options.source ?? 'library'
    if (!['library', 'camera'].includes(source)) fail('INVALID_ARGUMENT', "source 只能是 'library' / 'camera'")
    const mediaType = options.mediaType ?? 'image'
    if (!['image', 'video', 'any'].includes(mediaType)) fail('INVALID_ARGUMENT', "mediaType 只能是 'image' / 'video' / 'any'")
    let limit = 1
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 9) fail('INVALID_ARGUMENT', 'limit 必须是 1~9 的整数')
      limit = options.limit
    }
    if (source === 'camera' && limit !== 1) fail('INVALID_ARGUMENT', "source 为 'camera' 时 limit 必须是 1")
    if (source === 'camera') fail('UNSUPPORTED', '桌面端不支持直接拍照，请从相册选择（source: library）')

    const extensions = mediaType === 'image' ? IMAGE_EXT : mediaType === 'video' ? VIDEO_EXT : [...IMAGE_EXT, ...VIDEO_EXT]
    const dialogOptions = {
      properties: limit > 1 ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: mediaType === 'video' ? '视频' : mediaType === 'image' ? '图片' : '媒体', extensions }],
    }
    const win = deps.mainWindow()
    const result = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled || !result.filePaths?.length) return { files: [] }

    const files = []
    for (const filePath of result.filePaths.slice(0, limit)) {
      let stat
      try {
        stat = fs.statSync(filePath)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      const extension = path.extname(filePath).slice(1).toLowerCase()
      files.push({
        name: path.basename(filePath),
        mime: MIME[extension] ?? 'application/octet-stream',
        size: stat.size,
        data: fs.readFileSync(filePath).toString('base64'),
      })
    }
    return { files }
  }

  return {
    register(guard) {
      guard.handle('appshell:imagePicker:pick', async payload => pick(payload))
    },
    pick,
  }
}

module.exports = { createImagePicker }
