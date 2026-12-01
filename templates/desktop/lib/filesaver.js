'use strict'
// 通用能力组 fileSaver（桌面）：dialog.showSaveDialog + fs.writeFile，返回 { path }。
// name 只取 basename（杜绝 ../ 之类路径穿越），data 是 base64；用户取消按 CANCELLED 拒绝。

const fs = require('node:fs')
const path = require('node:path')

const MIME_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv', 'application/json': 'json',
  'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'application/zip': 'zip',
}

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

function base64Of(value) {
  if (typeof value !== 'string' || !value) fail('INVALID_ARGUMENT', 'data 必须是 base64 字符串')
  const text = value.replace(/\s+/g, '')
  const payload = /^data:[^,]*;base64,/.test(text) ? text.slice(text.indexOf(',') + 1) : text
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) fail('INVALID_ARGUMENT', 'data 不是合法的 base64')
  return payload
}

/** 文件名只留最后一段：'../../x' / 'a\\b\\c' / 'dir/x' 都只取 basename。 */
function safeName(value) {
  if (typeof value !== 'string' || !value) fail('INVALID_ARGUMENT', 'name 必须是非空字符串')
  const base = path.posix.basename(value.replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '').trim()
  if (!base || base === '.' || base === '..') fail('INVALID_ARGUMENT', 'name 不是合法的文件名')
  return base.slice(0, 200)
}

/**
 * @param {{ electron: typeof import('electron'),
 *   mainWindow: () => import('electron').BrowserWindow | null }} deps
 */
function createFileSaver(deps) {
  const { dialog } = deps.electron

  async function save(raw) {
    const options = raw ?? {}
    const name = safeName(options.name)
    const buffer = Buffer.from(base64Of(options.data), 'base64')
    const extension = path.extname(name).slice(1).toLowerCase() || MIME_EXT[String(options.mime ?? '')] || ''
    const dialogOptions = { defaultPath: name, ...(extension ? { filters: [{ name: '文件', extensions: [extension] }] } : {}) }
    const win = deps.mainWindow()
    const result = win ? await dialog.showSaveDialog(win, dialogOptions) : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled || !result.filePath) fail('CANCELLED', '用户取消了保存')
    fs.writeFileSync(result.filePath, buffer)
    return { path: result.filePath }
  }

  return {
    register(guard) {
      guard.handle('appshell:fileSaver:save', async payload => save(payload))
    },
    save,
  }
}

module.exports = { createFileSaver }
