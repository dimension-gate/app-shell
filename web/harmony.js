// Self-contained document-start script. The Harmony generator embeds this string in BridgeScript.ets.
function installHarmonyBridge() {
  const w = window
  if (w.top !== w.self || w.appshell || typeof w.appshellNative?.getInfo !== 'function' ||
      typeof w.appshellNative?.postMessage !== 'function') return
  const host = w.appshellNative
  const fail = (code, message) => Object.assign(new Error(message), { code })
  // Native plugin names HarmonyBridge.ets may advertise. Keep in sync with HARMONY_PLUGINS in src/harmony.mjs.
  const PLUGINS = ['App', 'Permissions', 'WebRecording', 'Clipboard', 'LocalNotifications', 'SecureStorage',
    'Network', 'AudioPlayer', 'ImagePicker', 'Geolocation', 'Screen', 'PrivacyScreen', 'FileSaver']
  // Events that may arrive through appshell:event; everything else is ignored.
  const EVENTS = {
    WebRecording: ['interrupted'],
    LocalNotifications: ['notification'],
    Network: ['change'],
    AudioPlayer: ['status'],
    Geolocation: ['position'],
    PrivacyScreen: ['captureChanged'],
  }
  const readInfo = () => {
    const info = JSON.parse(host.getInfo())
    if (info?.protocolVersion !== 1 || info.platform !== 'harmony' ||
        info.siteOrigin !== w.location.origin || !info.siteOrigin.startsWith('https://') ||
        typeof info.id !== 'string' || !info.id || typeof info.name !== 'string' || !info.name ||
        typeof info.appVersion !== 'string' || !info.appVersion ||
        !Number.isSafeInteger(info.build) || info.build < 1 || !Array.isArray(info.plugins) ||
        !info.plugins.includes('App') || info.plugins.some(name => !PLUGINS.includes(name))) {
      throw fail('UNTRUSTED_ORIGIN', 'Invalid Harmony host identity')
    }
    return Object.freeze({ ...info, plugins: Object.freeze([...info.plugins]) })
  }
  let info
  try { info = readInfo() } catch { return }
  let closed = false
  let sequence = 0
  const prefix = `hs-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const pending = new Map()
  const listeners = new Map()
  const eventKey = (plugin, event) => `${plugin}:${event}`
  const current = () => !closed && w.top === w.self && w.location.origin === info.siteOrigin
  const finish = (id, error, data) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    if (error) entry.reject(error)
    else entry.resolve(data)
  }
  const request = (plugin, method, options = {}) => {
    if (!current()) return Promise.reject(fail('PAGE_CLOSED', 'Harmony document is no longer active'))
    if (pending.size >= 64) return Promise.reject(fail('BUSY', 'Too many pending Harmony requests'))
    const id = `${prefix}-${++sequence}`
    let raw
    try {
      raw = JSON.stringify({ id, plugin, method, options })
      if (raw.length > 4096) throw fail('INVALID_ARGUMENT', 'Harmony request is too large')
    } catch (error) { return Promise.reject(error) }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(id, fail('TIMEOUT', 'Harmony host did not respond')), 15000)
      pending.set(id, { resolve, reject, timer })
      try { host.postMessage(raw) } catch { finish(id, fail('BRIDGE_ERROR', 'Harmony transport failed')) }
    })
  }
  const subscribe = (plugin, event, listener) => {
    if (!current()) throw fail('PAGE_CLOSED', 'Harmony document is no longer active')
    if (!EVENTS[plugin]?.includes(event) || typeof listener !== 'function') {
      throw fail('INVALID_ARGUMENT', `Unknown ${plugin} event`)
    }
    const key = eventKey(plugin, event)
    let set = listeners.get(key)
    if (!set) { set = new Set(); listeners.set(key, set) }
    set.add(listener)
    return { remove: async () => { set.delete(listener) } }
  }
  // Plugin events share one appshell:event channel; route by detail.plugin/detail.event to that plugin's listeners.
  const dispatch = event => {
    if (!current()) return
    const detail = event.detail
    if (!detail || typeof detail.plugin !== 'string' || typeof detail.event !== 'string' ||
        !EVENTS[detail.plugin]?.includes(detail.event)) return
    if (detail.data === null || typeof detail.data !== 'object') return
    if (detail.plugin === 'WebRecording' && typeof detail.data.reason !== 'string') return
    for (const listener of [...(listeners.get(eventKey(detail.plugin, detail.event)) ?? [])]) {
      try { listener(detail.data) } catch (error) { console.error('[appshell] event listener failed', error) }
    }
  }
  const response = event => {
    if (!current()) return
    const reply = event.detail
    if (!reply || typeof reply.id !== 'string' || typeof reply.ok !== 'boolean') return
    if (reply.ok) finish(reply.id, null, reply.data)
    else finish(reply.id, fail(typeof reply.error?.code === 'string' ? reply.error.code : 'NATIVE_ERROR',
      typeof reply.error?.message === 'string' ? reply.error.message : 'Harmony request failed'))
  }
  const close = () => {
    if (closed) return
    // Best effort release. Native navigation/lifecycle invalidation is the authoritative cleanup.
    try { host.postMessage(JSON.stringify({ id: `${prefix}-${++sequence}`, plugin: 'WebRecording',
      method: 'setState', options: { active: false, finishing: false } })) } catch { /* Host is already gone. */ }
    closed = true
    for (const id of pending.keys()) finish(id, fail('PAGE_CLOSED', 'Harmony document was closed'))
    listeners.clear()
    w.removeEventListener('appshell:response', response)
    w.removeEventListener('appshell:event', dispatch)
    w.removeEventListener('pagehide', close)
    w.addEventListener('pageshow', restore, { once: true })
  }
  // BFCache restores must create a fresh transport rather than reuse a closed lease or pending requests.
  const restore = event => { if (event.persisted) w.location.reload() }
  const listener = plugin => (name, callback) => subscribe(plugin, name, callback)
  const pluginMap = {
    App: Object.freeze({
      getInfoSync: () => {
        if (!current()) throw fail('PAGE_CLOSED', 'Harmony document is no longer active')
        return readInfo()
      },
      getInfo: () => request('App', 'getInfo'),
    }),
    // Shared contract name used by web/index.js. Native keeps the historical App branch; share is not registered.
    AppControl: Object.freeze({
      getInfoSync: () => {
        if (!current()) throw fail('PAGE_CLOSED', 'Harmony document is no longer active')
        return readInfo()
      },
      getInfo: () => request('App', 'getInfo'),
      openUrl: options => request('App', 'openUrl', options),
      takePendingLinks: () => request('App', 'takePendingLinks'),
    }),
  }
  if (info.plugins.includes('Permissions')) pluginMap.Permissions = Object.freeze({
    check: options => request('Permissions', 'check', options),
    request: options => request('Permissions', 'request', options),
    openSettings: () => request('Permissions', 'openSettings'),
  })
  if (info.plugins.includes('WebRecording')) pluginMap.WebRecording = Object.freeze({
    setState: options => request('WebRecording', 'setState', options),
    addListener: listener('WebRecording'),
  })
  if (info.plugins.includes('Clipboard')) pluginMap.Clipboard = Object.freeze({
    writeText: options => request('Clipboard', 'writeText', options),
    readText: () => request('Clipboard', 'readText'),
    writeImage: options => request('Clipboard', 'writeImage', options),
    readImage: () => request('Clipboard', 'readImage'),
  })
  if (info.plugins.includes('LocalNotifications')) pluginMap.LocalNotifications = Object.freeze({
    request: () => request('LocalNotifications', 'request'),
    schedule: options => request('LocalNotifications', 'schedule', options),
    cancel: options => request('LocalNotifications', 'cancel', options),
    cancelAll: () => request('LocalNotifications', 'cancelAll'),
    list: () => request('LocalNotifications', 'list'),
    addListener: listener('LocalNotifications'),
  })
  if (info.plugins.includes('SecureStorage')) pluginMap.SecureStorage = Object.freeze({
    get: options => request('SecureStorage', 'get', options),
    set: options => request('SecureStorage', 'set', options),
    remove: options => request('SecureStorage', 'remove', options),
    clear: () => request('SecureStorage', 'clear'),
  })
  if (info.plugins.includes('Network')) pluginMap.Network = Object.freeze({
    getStatus: () => request('Network', 'getStatus'),
    addListener: listener('Network'),
  })
  if (info.plugins.includes('AudioPlayer')) pluginMap.AudioPlayer = Object.freeze({
    load: options => request('AudioPlayer', 'load', options),
    play: options => request('AudioPlayer', 'play', options),
    pause: options => request('AudioPlayer', 'pause', options),
    seek: options => request('AudioPlayer', 'seek', options),
    stop: options => request('AudioPlayer', 'stop', options),
    setVolume: options => request('AudioPlayer', 'setVolume', options),
    getStatus: options => request('AudioPlayer', 'getStatus', options),
    addListener: listener('AudioPlayer'),
  })
  if (info.plugins.includes('ImagePicker')) pluginMap.ImagePicker = Object.freeze({
    pick: options => request('ImagePicker', 'pick', options),
  })
  if (info.plugins.includes('Geolocation')) pluginMap.Geolocation = Object.freeze({
    getCurrent: options => request('Geolocation', 'getCurrent', options),
    watch: () => request('Geolocation', 'watch'),
    clearWatch: options => request('Geolocation', 'clearWatch', options),
    addListener: listener('Geolocation'),
  })
  if (info.plugins.includes('Screen')) pluginMap.Screen = Object.freeze({
    setKeepAwake: options => request('Screen', 'setKeepAwake', options),
    setOrientation: options => request('Screen', 'setOrientation', options),
    setFullscreen: options => request('Screen', 'setFullscreen', options),
  })
  if (info.plugins.includes('PrivacyScreen')) pluginMap.PrivacyScreen = Object.freeze({
    setEnabled: options => request('PrivacyScreen', 'setEnabled', options),
    addListener: listener('PrivacyScreen'),
  })
  if (info.plugins.includes('FileSaver')) pluginMap.FileSaver = Object.freeze({
    save: options => request('FileSaver', 'save', options),
  })
  w.addEventListener('appshell:response', response)
  w.addEventListener('appshell:event', dispatch)
  w.addEventListener('pagehide', close)
  Object.defineProperty(w, 'appshell', { value: Object.freeze({ platform: 'harmony', info, plugins: Object.freeze(pluginMap) }),
    configurable: false, writable: false })
}

export const HARMONY_BOOTSTRAP = `;(${installHarmonyBridge.toString()})();`
