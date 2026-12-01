'use strict'
// 通用能力组 biometrics（桌面）：只有 macOS 的 Touch ID。
// 其它平台主进程不注册这个插件（见 main.js）；这里仍对非 darwin 返回 available:false / UNSUPPORTED，
// 防止误注册或以后改平台判断时抛奇怪的原生错误。

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

function availability(electron) {
  if (process.platform !== 'darwin') return { available: false, kind: 'none' }
  let allowed = false
  try {
    allowed = electron.systemPreferences.canPromptTouchID()
  } catch {
    allowed = false
  }
  return allowed ? { available: true, kind: 'fingerprint' } : { available: false, kind: 'none' }
}

/**
 * @param {{ electron: typeof import('electron') }} deps
 */
function createBiometrics(deps) {
  const { systemPreferences } = deps.electron

  return {
    register(guard) {
      guard.handle('appshell:biometrics:available', async () => availability(deps.electron))
      guard.handle('appshell:biometrics:authenticate', async ({ reason }) => {
        if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) fail('INVALID_ARGUMENT', 'reason 必须是 1~500 个字符')
        let allowed = false
        try {
          allowed = process.platform === 'darwin' && systemPreferences.canPromptTouchID()
        } catch {
          allowed = false
        }
        if (!allowed) fail('UNSUPPORTED', '这台设备不支持 Touch ID')
        try {
          await systemPreferences.promptTouchID(reason)
        } catch (error) {
          const message = String(error?.message ?? error)
          if (/cancel/i.test(message)) fail('CANCELLED', '用户取消了生物识别')
          if (/lock|too many|attempts/i.test(message)) fail('LOCKED_OUT', '生物识别连续失败已被锁定')
          fail('FAILED', message)
        }
        return { success: true }
      })
    },
  }
}

module.exports = { createBiometrics }
