'use strict'
// 通用能力组 network（桌面）：主进程每 2 秒用 net.isOnline() 轮询，状态变化时广播
// appshell:network:change。桌面恒为不计费（metered=false）；type 用 os.networkInterfaces() 粗略判断。

const os = require('node:os')

const POLL_MS = 2000

/** 连接类型：线网优先 wifi（名字像无线网卡时），失败给 unknown。 */
function classify() {
  let interfaces
  try {
    interfaces = os.networkInterfaces()
  } catch {
    return 'unknown'
  }
  let wifi = false
  let wired = false
  for (const [name, addresses] of Object.entries(interfaces ?? {})) {
    for (const address of addresses ?? []) {
      if (address.internal) continue
      if (address.family !== 'IPv4' && address.family !== 4) continue
      if (/^(wl|wlan|wi-?fi)/i.test(name)) wifi = true
      else if (/^(en|eth|eno|ens|enp|em)/i.test(name)) wired = true
    }
  }
  if (wifi) return 'wifi'
  if (wired) return 'ethernet'
  return 'unknown'
}

/**
 * @param {{ electron: typeof import('electron'), send: (channel: string, payload: unknown) => void }} deps
 */
function createNetwork(deps) {
  const { net } = deps.electron
  let timer = null
  let last = null

  function status() {
    let connected = false
    try {
      connected = net.isOnline()
    } catch {
      connected = false
    }
    return { connected, type: connected ? classify() : 'none', metered: false }
  }

  function poll() {
    const next = status()
    const encoded = JSON.stringify(next)
    if (encoded === last) return
    last = encoded
    deps.send('appshell:network:change', next)
  }

  return {
    register(guard) {
      guard.handle('appshell:network:getStatus', async () => status())
      last = JSON.stringify(status())
      if (timer === null) timer = setInterval(poll, POLL_MS)
    },
    status,
    stop() {
      if (timer !== null) clearInterval(timer)
      timer = null
    },
  }
}

module.exports = { createNetwork }
