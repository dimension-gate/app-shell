'use strict'
// 系统集成（能力组 system，桌面部分）：托盘与菜单、应用菜单文字、主窗口控制、关闭拦截、退出确认、系统隐私设置。
// 菜单项文字、点了以后做什么都在网页：主进程只把 trayItem 事件转给主窗口。

const { normalizeLabels } = require('./menu')
const { PRIVACY_PANES } = require('./privacy')


const ITEM_ID = /^[a-z][a-z0-9-]{0,31}$/
// 外壳自己处理的托盘菜单项：show = 显示主窗口，quit = 退出（走 before-quit，退出确认照常生效）
const TRAY_ROLES = ['show', 'quit', 'separator']
const HIDE_ACTIONS = ['hide', 'minimize']
const MAX_WAIT_MS = 30_000

function text(value, where, max) {
  if (typeof value !== 'string' || !value || value.length > max) throw new Error(`${where} 必须是 1~${max} 个字符`)
  return value
}

/**
 * 托盘参数。items 里可以用 role 放外壳自己处理的项（show / quit / separator，前两个要给 label）；
 * 一个 role 项都没有时沿用旧行为：页面的项后面自动追加「显示 / 退出」。
 */
function normalizeTray(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('setTray 需要参数')
  if (typeof spec.visible !== 'boolean') throw new Error('visible 必须是布尔')
  const items = spec.items ?? []
  if (!Array.isArray(items) || items.length > 20) throw new Error('items 必须是数组（最多 20 项）')
  const out = items.map(item => {
    if (!item || typeof item !== 'object') throw new Error('菜单项必须是对象')
    if (item.role !== undefined) {
      if (!TRAY_ROLES.includes(item.role)) throw new Error(`菜单项 role 只能是 ${TRAY_ROLES.join(' / ')}`)
      if (item.role === 'separator') return { role: 'separator' }
      return { role: item.role, label: text(item.label, '菜单项 label', 40) }
    }
    if (!ITEM_ID.test(item.id ?? '')) throw new Error('菜单项 id 必须是小写字母开头、只含小写字母数字和 -')
    text(item.label, '菜单项 label', 40)
    return { id: item.id, label: item.label, enabled: item.enabled !== false }
  })
  if (spec.tooltip !== undefined && (typeof spec.tooltip !== 'string' || spec.tooltip.length > 64)) throw new Error('tooltip 最多 64 个字符')
  return { visible: spec.visible, tooltip: spec.tooltip ?? '', items: out, roles: out.some(item => item.role) }
}

/**
 * 退出确认参数：reason 为 null 表示「现在退出不会丢东西」。
 * waitMs > 0 时，用户确认退出后外壳先发 prepareQuit，等网页把 reason 清成 null（收尾做完）再退；
 * 超时弹 timeout 那个对话框，让用户选「取消退出」还是「仍然退出」。
 */
function normalizeUnloadPrompt(spec) {
  if (spec === null) return null
  if (!spec || typeof spec !== 'object') throw new Error('setUnloadPrompt 需要对象或 null')
  return {
    message: text(spec.message, 'message', 300),
    detail: spec.detail === undefined ? undefined : text(spec.detail, 'detail', 1000),
    cancelLabel: text(spec.cancelLabel, 'cancelLabel', 40),
    confirmLabel: text(spec.confirmLabel, 'confirmLabel', 40),
  }
}

function normalizeQuitGuard(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('preventQuit 需要参数')
  if (spec.reason === null) return null
  const guard = {
    reason: text(spec.reason, 'reason', 80),
    detail: spec.detail === undefined ? undefined : text(spec.detail, 'detail', 300),
    cancelLabel: spec.cancelLabel === undefined ? '取消' : text(spec.cancelLabel, 'cancelLabel', 30),
    confirmLabel: spec.confirmLabel === undefined ? '仍然退出' : text(spec.confirmLabel, 'confirmLabel', 30),
    waitMs: spec.waitMs ?? 0,
    timeout: null,
  }
  if (!Number.isInteger(guard.waitMs) || guard.waitMs < 0 || guard.waitMs > MAX_WAIT_MS) throw new Error(`waitMs 必须是 0~${MAX_WAIT_MS} 的整数`)
  if (guard.waitMs > 0) {
    const t = spec.timeout
    if (!t || typeof t !== 'object') throw new Error('waitMs > 0 时 timeout 必填：{ message, detail?, cancelLabel, confirmLabel }')
    guard.timeout = {
      message: text(t.message, 'timeout.message', 80),
      detail: t.detail === undefined ? undefined : text(t.detail, 'timeout.detail', 300),
      cancelLabel: text(t.cancelLabel, 'timeout.cancelLabel', 30),
      confirmLabel: text(t.confirmLabel, 'timeout.confirmLabel', 30),
    }
  }
  return guard
}

/**
 * @param {{ electron: typeof import('electron'), appName: string, trayIcon: string, trayTemplateIcon: string | null,
 *   mainWindow: () => import('electron').BrowserWindow | null, send: (channel: string, payload: unknown) => void,
 *   isQuitting: () => boolean, onMenuLabels: (labels: Record<string, string>) => void }} deps
 */
function createSystemShell(deps) {
  const { Tray, Menu, nativeImage, shell, app, dialog } = deps.electron
  let tray = null
  let interceptHide = false
  let hideAction = 'hide'
  let unloadPrompt = null
  let quitGuard = null
  /** 网页清掉 quitGuard 时通知正在等收尾的那次退出。 */
  let onGuardCleared = null
  let prompting = false
  /** 用户已经确认过这次退出：再来的 before-quit 不再拦。 */
  let confirmed = false

  function trayImage() {
    // macOS 用模板图（纯黑 + alpha），系统按浅色 / 深色菜单栏自动反色；其他系统用彩色小图标
    if (process.platform === 'darwin' && deps.trayTemplateIcon) {
      const image = nativeImage.createFromPath(deps.trayTemplateIcon)
      image.setTemplateImage(true)
      return image
    }
    const image = nativeImage.createFromPath(deps.trayIcon).resize({ width: 18, height: 18 })
    if (process.platform === 'darwin') image.setTemplateImage(false)
    return image
  }

  function setTray(raw) {
    const spec = normalizeTray(raw)
    if (!spec.visible) {
      tray?.destroy()
      tray = null
      return
    }
    if (!tray) tray = new Tray(trayImage())
    tray.setToolTip(spec.tooltip || deps.appName)
    const item = entry => {
      if (entry.role === 'separator') return { type: 'separator' }
      if (entry.role === 'show') return { label: entry.label, click: () => mainWindow('show') }
      if (entry.role === 'quit') return { label: entry.label, click: () => app.quit() }
      return { label: entry.label, enabled: entry.enabled, click: () => deps.send('appshell:system:trayItem', { id: entry.id }) }
    }
    tray.setContextMenu(Menu.buildFromTemplate([
      ...spec.items.map(item),
      ...(spec.roles ? [] : [
        ...(spec.items.length ? [{ type: 'separator' }] : []),
        { label: `显示 ${deps.appName}`, click: () => mainWindow('show') },
        { label: '退出', click: () => app.quit() },
      ]),
    ]))
  }

  function mainWindow(action) {
    const win = deps.mainWindow()
    if (!win) throw new Error('主窗口不存在')
    if (action === 'show') {
      // 应用可能处于「窗口全藏、只剩托盘」的状态：先把 Dock 图标找回来
      if (process.platform === 'darwin') void app.dock?.show()
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    } else if (action === 'hide') win.hide()
    else if (action === 'minimize') win.minimize()
    else if (action === 'restore') win.restore()
    else if (action === 'focus') win.focus()
    else throw new Error('action 只能是 show / hide / minimize / restore / focus')
  }

  function attachUnloadPrompt(win) {
    win.webContents.on('will-prevent-unload', event => {
      if (!unloadPrompt) return
      const prompt = unloadPrompt
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: [prompt.cancelLabel, prompt.confirmLabel],
        defaultId: 0,
        cancelId: 0,
        message: prompt.message,
        ...(prompt.detail === undefined ? {} : { detail: prompt.detail }),
      })
      // Electron uses preventDefault here to override the page's unload veto.
      if (choice === 1) event.preventDefault()
    })
  }

  /** 主窗口创建后调用：拦截关闭 / 最小化时先通知网页（例如录音中先弹出悬浮窗），再隐藏或最小化。 */
  function attach(win) {
    attachUnloadPrompt(win)
    win.on('close', event => {
      if (!interceptHide || deps.isQuitting() || confirmed) return
      event.preventDefault()
      if (hideAction === 'minimize') {
        // 最小化会再发一次 minimize 事件，那里通知网页
        win.minimize()
        return
      }
      deps.send('appshell:system:mainWindowWillHide', { reason: 'close' })
      win.hide()
    })
    win.on('minimize', () => {
      if (interceptHide) deps.send('appshell:system:mainWindowWillHide', { reason: 'minimize' })
    })
  }

  function waitForGuardCleared(ms) {
    if (!quitGuard) return Promise.resolve(true)
    return new Promise(resolve => {
      const timer = setTimeout(() => { onGuardCleared = null; resolve(false) }, ms)
      onGuardCleared = () => { clearTimeout(timer); onGuardCleared = null; resolve(true) }
    })
  }

  async function confirmAndQuit() {
    // 对话框开着时用户又按了 ⌘Q：同一时间只有一个对话框
    if (prompting) return
    prompting = true
    try {
      const guard = quitGuard
      // 托盘菜单退出时主窗口可能藏着：先叫出来，免得对话框没有归属
      try { mainWindow('show') } catch { /* 主窗口不在时对话框独立显示 */ }
      const win = deps.mainWindow() ?? undefined
      const options = {
        type: 'warning', message: guard.reason, ...(guard.detail ? { detail: guard.detail } : {}),
        buttons: [guard.cancelLabel, guard.confirmLabel], defaultId: 0, cancelId: 0, noLink: true,
      }
      const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
      if (response !== 1) return
      deps.send('appshell:system:prepareQuit', {})
      if (guard.waitMs > 0 && !(await waitForGuardCleared(guard.waitMs))) {
        const t = guard.timeout
        const force = await dialog.showMessageBox({
          type: 'warning', message: t.message, ...(t.detail ? { detail: t.detail } : {}),
          buttons: [t.cancelLabel, t.confirmLabel], defaultId: 0, cancelId: 0, noLink: true,
        })
        if (force.response !== 1) return
        // 明确选择仍然退出：不再等页面（beforeunload 或无响应的页面不能再拦）
        confirmed = true
        app.quit()
        app.exit(0)
        return
      }
      confirmed = true
      app.quit()
    } finally {
      prompting = false
    }
  }

  return {
    attach,
    attachUnloadPrompt,
    /** before-quit 时调用：网页设了 preventQuit 就拦下这次退出、先确认；返回 true 表示已拦下。 */
    interceptQuit(event) {
      if (!quitGuard || confirmed || deps.isQuitting()) return false
      event.preventDefault()
      void confirmAndQuit()
      return true
    },
    destroy() {
      tray?.destroy()
      tray = null
    },
    register(guard) {
      guard.handle('appshell:system:setTray', payload => setTray(payload))
      guard.handle('appshell:system:setMenuLabels', ({ labels }) => deps.onMenuLabels(normalizeLabels(labels)))
      guard.handle('appshell:system:mainWindow', ({ action }) => mainWindow(action))
      guard.handle('appshell:system:setHideBehavior', ({ intercept, action }) => {
        if (action !== undefined && !HIDE_ACTIONS.includes(action)) throw new Error(`action 只能是 ${HIDE_ACTIONS.join(' / ')}`)
        interceptHide = Boolean(intercept)
        hideAction = action ?? 'hide'
      })
      guard.handle('appshell:system:setUnloadPrompt', payload => {
        unloadPrompt = normalizeUnloadPrompt(payload)
      })
      guard.handle('appshell:system:preventQuit', payload => {
        quitGuard = normalizeQuitGuard(payload)
        if (!quitGuard) onGuardCleared?.()
      })
      guard.handle('appshell:system:openPrivacySettings', async ({ pane }) => {
        const url = PRIVACY_PANES[process.platform]?.[pane]
        if (!url) throw new Error(`这个系统不支持打开 ${pane} 设置`)
        await shell.openExternal(url)
      })
    },
  }
}

module.exports = { createSystemShell, normalizeTray, normalizeUnloadPrompt, normalizeQuitGuard, PRIVACY_PANES }
