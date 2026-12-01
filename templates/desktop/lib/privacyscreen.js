'use strict'
// 通用能力组 privacyScreen（桌面）：win.setContentProtection(enabled)。
// 桌面无法检测屏幕录制 / 截图（没有 UIScreen.isCaptured 这类接口）：启用时发一次 captured:false，
// 之后不再有事件；页面只能靠 setEnabled 自己控制。

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

/**
 * @param {{ mainWindow: () => import('electron').BrowserWindow | null,
 *   send: (channel: string, payload: unknown) => void }} deps
 */
function createPrivacyScreen(deps) {
  function setEnabled({ enabled }) {
    if (typeof enabled !== 'boolean') fail('INVALID_ARGUMENT', 'enabled 必须是布尔')
    const win = deps.mainWindow()
    if (!win) fail('FAILED', '主窗口不存在')
    win.setContentProtection(enabled)
    if (enabled) deps.send('appshell:privacyScreen:captureChanged', { captured: false })
    return { ok: true }
  }

  return {
    register(guard) {
      guard.handle('appshell:privacyScreen:setEnabled', async payload => setEnabled(payload))
    },
  }
}

module.exports = { createPrivacyScreen }
