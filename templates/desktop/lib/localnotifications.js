'use strict'
// 通用能力组 localNotifications（桌面）：Electron Notification + 内存定时器。
// 插件名 LocalNotifications；只在应用运行期间有效（退出后不补发），点击通知时经
// appshell:localnotifications:notification 转给页面。桌面没有可查询的通知授权，isSupported 即视为 granted。

const ID = /^[A-Za-z0-9._-]{1,128}$/
const MAX_PENDING = 64
// setTimeout 的上限约 24.8 天：更远的通知分段等到点。
const MAX_TIMEOUT = 2 ** 31 - 1

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

function text(value, where, max) {
  if (typeof value !== 'string' || value.length > max) fail('INVALID_ARGUMENT', `${where} 必须是 0~${max} 个字符的字符串`)
  return value
}

/**
 * @param {{ electron: typeof import('electron'), send: (channel: string, payload: unknown) => void }} deps
 */
function createLocalNotifications(deps) {
  const { Notification } = deps.electron
  /** id → 待发通知（含定时器） */
  const pending = new Map()

  function supported() {
    try {
      return Notification.isSupported()
    } catch {
      return false
    }
  }

  function clearTimer(entry) {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
  }

  function fire(entry) {
    pending.delete(entry.id)
    if (!supported()) return
    const notification = new Notification({ title: entry.title, body: entry.body })
    notification.on('click', () => deps.send('appshell:localnotifications:notification', { id: entry.id, data: entry.data }))
    notification.show()
  }

  function arm(entry) {
    const delay = entry.at - Date.now()
    if (delay <= 0) {
      fire(entry)
      return
    }
    entry.timer = setTimeout(() => {
      // 到点后再判断一次：超过 setTimeout 上限的远通知分段等待
      if (entry.at - Date.now() > 0) arm(entry)
      else fire(entry)
    }, Math.min(delay, MAX_TIMEOUT))
  }

  function schedule(raw) {
    const spec = raw ?? {}
    if (typeof spec.id !== 'string' || !ID.test(spec.id)) fail('INVALID_ARGUMENT', 'id 必须是 1~128 个字符，只含字母数字 . _ -')
    const title = text(spec.title, 'title', 200)
    if (!title) fail('INVALID_ARGUMENT', 'title 不能为空')
    const body = spec.body === undefined ? '' : text(spec.body, 'body', 2000)
    if (!Number.isFinite(spec.at) || !Number.isInteger(spec.at)) fail('INVALID_ARGUMENT', 'at 必须是 epoch 毫秒整数')
    if (spec.at <= Date.now()) fail('INVALID_ARGUMENT', 'at 必须晚于当前时间')
    if (!pending.has(spec.id) && pending.size >= MAX_PENDING) fail('INVALID_ARGUMENT', `同时最多 ${MAX_PENDING} 条待发通知`)
    if (spec.data !== undefined && (spec.data === null || typeof spec.data !== 'object')) fail('INVALID_ARGUMENT', 'data 必须是对象')
    const previous = pending.get(spec.id)
    if (previous) clearTimer(previous)
    const entry = { id: spec.id, title, body, at: spec.at, data: spec.data ?? {}, timer: null }
    pending.set(entry.id, entry)
    arm(entry)
    return { id: entry.id }
  }

  function cancel({ id }) {
    const entry = pending.get(id)
    if (entry) {
      clearTimer(entry)
      pending.delete(id)
    }
    return { ok: true }
  }

  function cancelAll() {
    for (const entry of pending.values()) clearTimer(entry)
    pending.clear()
    return { ok: true }
  }

  function list() {
    return {
      notifications: [...pending.values()]
        .sort((a, b) => a.at - b.at)
        .map(({ id, title, body, at, data }) => ({ id, title, body, at, data })),
    }
  }

  return {
    register(guard) {
      guard.handle('appshell:localNotifications:request', async () => ({ status: supported() ? 'granted' : 'unsupported' }))
      guard.handle('appshell:localNotifications:schedule', async payload => schedule(payload))
      guard.handle('appshell:localNotifications:cancel', async payload => cancel(payload))
      guard.handle('appshell:localNotifications:cancelAll', async () => cancelAll())
      guard.handle('appshell:localNotifications:list', async () => list())
    },
    stop() {
      for (const entry of pending.values()) clearTimer(entry)
      pending.clear()
    },
  }
}

module.exports = { createLocalNotifications }
