'use strict'
// 统一权限接口（桌面）：与 iOS / Android 同名同语义。只回答 appshell.config.json 声明过的权限。
// macOS / Windows 的麦克风、摄像头走系统隐私设置；其余能力桌面浏览器内核自己处理或不支持。

const { Notification, shell, systemPreferences } = require('electron')
const { supportedOs: systemAudioSupported } = require('./systemaudio')
const { PERMISSION_SETTINGS } = require('./privacy')

// systemAudio 只在桌面、且开了 systemAudio 能力组时可问（不进 appshell.config.json 的 permissions，那是三端共用的清单）。
const KNOWN = ['microphone', 'camera', 'notifications', 'photos', 'location', 'systemAudio']

function mediaState(type) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'granted'
  const status = systemPreferences.getMediaAccessStatus(type)
  if (status === 'granted') return 'granted'
  if (status === 'not-determined') return 'prompt'
  if (status === 'restricted') return 'unsupported'
  return 'denied'
}

function state(name) {
  switch (name) {
    case 'microphone':
      return mediaState('microphone')
    case 'camera':
      return mediaState('camera')
    case 'systemAudio':
      // macOS 的系统声音授权既查不到也不能主动申请：第一次采集时系统自己弹，拒了之后表现为一直静音
      // （SystemAudio 的 'silent' 事件）。所以支持的系统上永远是 prompt。Windows 走 getDisplayMedia，没有系统授权。
      if (process.platform === 'darwin') return systemAudioSupported() ? 'prompt' : 'unsupported'
      return process.platform === 'win32' ? 'granted' : 'unsupported'
    case 'notifications':
      // 桌面系统没有可查询的通知授权状态；首次发通知时由系统处理。
      return Notification.isSupported() ? 'granted' : 'unsupported'
    default:
      // photos（桌面保存走下载 / 保存对话框）与 location（需要第三方定位服务）不提供。
      return 'unsupported'
  }
}

async function request(name) {
  if ((name === 'microphone' || name === 'camera') && process.platform === 'darwin' && state(name) === 'prompt') {
    await systemPreferences.askForMediaAccess(name)
  }
  return state(name)
}

function parseNames(names, declared) {
  if (!Array.isArray(names) || names.length === 0) throw new Error('names must be a non-empty array of strings')
  const out = []
  for (const name of names) {
    if (!KNOWN.includes(name)) throw new Error(`unknown permission ${name}`)
    if (!declared.includes(name)) throw new Error(`${name} is not declared in appshell.config.json permissions`)
    if (!out.includes(name)) out.push(name)
  }
  return out
}

const SETTINGS = PERMISSION_SETTINGS

function registerPermissions({ guard, declared }) {
  guard.handle('appshell:permissions:check', async ({ names }) => {
    const result = {}
    for (const name of parseNames(names, declared)) result[name] = state(name)
    return result
  })
  guard.handle('appshell:permissions:request', async ({ names }) => {
    const result = {}
    for (const name of parseNames(names, declared)) result[name] = await request(name)
    return result
  })
  guard.handle('appshell:permissions:openSettings', async ({ name }) => {
    if (name === 'systemAudio' && !declared.includes('systemAudio')) throw new Error('systemAudio is not enabled (capability systemAudio)')
    const target = SETTINGS[process.platform]?.[name] ?? SETTINGS[process.platform]?.microphone
    if (!target) throw new Error('system settings are unavailable on this platform')
    await shell.openExternal(target)
    return true
  })
}

module.exports = { registerPermissions, parseNames }
