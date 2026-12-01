'use strict'
// 通用能力组 screen（桌面）：常亮（powerSaveBlocker）与全屏。
// 文件名不叫 screen.js：那个是能力组 screenCapture 的桌面实现（ScreenCapture 插件，通道 appshell:screen:*）。
// 屏幕方向由用户 / 操作系统决定，桌面没有可调接口。

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

/**
 * @param {{ electron: typeof import('electron'),
 *   mainWindow: () => import('electron').BrowserWindow | null }} deps
 */
function createScreenControl(deps) {
  const { powerSaveBlocker } = deps.electron
  let blockerId = null

  function setKeepAwake({ enabled }) {
    if (typeof enabled !== 'boolean') fail('INVALID_ARGUMENT', 'enabled 必须是布尔')
    if (enabled) {
      if (blockerId === null || !powerSaveBlocker.isStarted(blockerId)) blockerId = powerSaveBlocker.start('prevent-display-sleep')
    } else if (blockerId !== null) {
      if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId)
      blockerId = null
    }
    return { ok: true }
  }

  function setOrientation({ orientation }) {
    if (!['portrait', 'landscape', 'auto'].includes(orientation)) fail('INVALID_ARGUMENT', "orientation 只能是 'portrait' / 'landscape' / 'auto'")
    // 'auto' 就是当前行为（无需操作）；指定具体方向桌面做不到，不假装成功。
    if (orientation !== 'auto') fail('UNSUPPORTED', '桌面端不能改变屏幕方向')
    return { ok: true }
  }

  function setFullscreen({ enabled }) {
    if (typeof enabled !== 'boolean') fail('INVALID_ARGUMENT', 'enabled 必须是布尔')
    const win = deps.mainWindow()
    if (!win) fail('FAILED', '主窗口不存在')
    win.setFullScreen(enabled)
    return { ok: true }
  }

  return {
    register(guard) {
      guard.handle('appshell:screen:setKeepAwake', async payload => setKeepAwake(payload))
      guard.handle('appshell:screen:setOrientation', async payload => setOrientation(payload))
      guard.handle('appshell:screen:setFullscreen', async payload => setFullscreen(payload))
    },
    stop() {
      if (blockerId !== null && powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId)
      blockerId = null
    },
  }
}

module.exports = { createScreenControl }
