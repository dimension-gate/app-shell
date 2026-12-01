import test from 'node:test'
import assert from 'node:assert/strict'

import { startNativeRecording, nativeRecorderAvailable, recoverNativeRecording } from '../web/index.js'

// 模拟原生插件：段先「落盘」（store），再按需推事件；drop 集合里的段不推（模拟 JS 被挂起）。
function fakeRecorder({ total, drop = new Set(), reorder = false }) {
  const listeners = { chunk: [], state: [] }
  const store = new Map()
  const acks = []
  let lastSeq = 0
  const sessionId = '00000000-0000-4000-8000-000000000001'
  const data = Buffer.from(new Int16Array([1, -2, 3]).buffer).toString('base64')
  const produce = () => {
    const pending = []
    while (lastSeq < total) {
      lastSeq += 1
      const chunk = { sessionId, seq: lastSeq, sampleRate: 16000, level: 0.1, data }
      store.set(lastSeq, chunk)
      if (!drop.has(lastSeq)) pending.push(chunk)
    }
    if (reorder) pending.reverse()
    for (const chunk of pending) listeners.chunk.forEach(fn => fn(chunk))
  }
  const plugin = {
    async addListener(name, fn) { listeners[name].push(fn); return { remove: async () => {} } },
    async start() {
      listeners.state.forEach(fn => fn({ state: 'recording', reason: 'started', sessionId }))
      setTimeout(produce, 0)
      return { sessionId }
    },
    async stop() { return { sessionId, lastSeq, durationMs: lastSeq * 500 } },
    async pause() {}, async resume() {},
    async readChunks({ afterSeq, limit }) {
      const chunks = []
      for (let s = afterSeq + 1; s <= lastSeq && chunks.length < limit; s++) if (store.has(s)) chunks.push(store.get(s))
      const next = chunks.length ? chunks[chunks.length - 1].seq + 1 : afterSeq + 1
      return { sessionId, lastSeq, chunks, hasMore: next <= lastSeq }
    },
    async ack({ uptoSeq }) { acks.push(uptoSeq); for (const s of [...store.keys()]) if (s <= uptoSeq) store.delete(s); return {} },
    async listSessions() { return { sessions: [] } },
  }
  return { plugin, acks, store }
}

function install(plugin) {
  globalThis.window = { Capacitor: { Plugins: { NativeRecorder: plugin } } }
  globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
}

const tick = () => new Promise(r => setTimeout(r, 5))

test('浏览器里（无壳）报告不可用', () => {
  globalThis.window = {}
  assert.equal(nativeRecorderAvailable(), false)
})

test('事件丢失时补拉，交付按序且不重复，结束后全部 ack', async () => {
  const fake = fakeRecorder({ total: 25, drop: new Set([3, 4, 5, 11, 12, 13, 14, 15, 16, 17, 25]) })
  install(fake.plugin)
  const seqs = []
  const states = []
  const rec = await startNativeRecording({ sampleRate: 16000, chunkMs: 500, onChunk: c => seqs.push(c.seq), onState: s => states.push(s.reason) })
  await tick()
  const summary = await rec.stop()
  assert.deepEqual(seqs, Array.from({ length: 25 }, (_, i) => i + 1))
  assert.equal(summary.lastSeq, 25)
  assert.equal(fake.store.size, 0)
  assert.deepEqual(states, ['started'])
})

test('事件乱序到达也按序交付', async () => {
  const fake = fakeRecorder({ total: 8, reorder: true })
  install(fake.plugin)
  const seqs = []
  const rec = await startNativeRecording({ sampleRate: 16000, chunkMs: 500, onChunk: c => seqs.push(c.seq) })
  await tick()
  await rec.stop()
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8])
})

test('onChunk 失败的段不 ack，stop 报未交付完整，段留给恢复流程', async () => {
  const fake = fakeRecorder({ total: 6 })
  install(fake.plugin)
  let fail = true
  const seqs = []
  const original = console.error
  console.error = () => {}
  try {
    const rec = await startNativeRecording({ sampleRate: 16000, chunkMs: 500, onChunk: c => {
      if (c.seq === 4 && fail) throw new Error('upload failed')
      seqs.push(c.seq)
    } })
    await tick()
    await assert.rejects(rec.stop(), /未交付完整：3\/6/)
  } finally {
    console.error = original
  }
  assert.ok(fake.store.has(4) && fake.store.has(6))
  fail = false
  const recovered = []
  await recoverNativeRecording(fake.plugin && '00000000-0000-4000-8000-000000000001', c => recovered.push(c.seq))
  assert.deepEqual(recovered.filter(s => s >= 4), [4, 5, 6])
  assert.equal(fake.store.size, 0)
})

test('PCM 解码为 Int16Array', async () => {
  const fake = fakeRecorder({ total: 1 })
  install(fake.plugin)
  let pcm
  const rec = await startNativeRecording({ sampleRate: 16000, chunkMs: 500, onChunk: c => { pcm = c.pcm } })
  await tick()
  await rec.stop()
  assert.deepEqual([...pcm], [1, -2, 3])
})

test('waitForBackgroundUpload：事件丢了也能靠轮询拿到结束状态', async () => {
  const { waitForBackgroundUpload, shellPermissions, backgroundUploadAvailable } = await import('../web/index.js')
  let state = 'running'
  globalThis.window = { Capacitor: { Plugins: { BackgroundUpload: {
    enqueue() {}, async get({ id }) { return { id, state } },
    async addListener() { return { remove: async () => {} } },
  } } } }
  assert.equal(backgroundUploadAvailable(), true)
  assert.equal(shellPermissions(), undefined)
  setTimeout(() => { state = 'succeeded' }, 20)
  const record = await waitForBackgroundUpload('u1', { pollMs: 10 })
  assert.equal(record.state, 'succeeded')
})

test('桌面壳：插件挂在 window.appshell.plugins，平台识别为 desktop', async () => {
  const { shellPlatform, nativeRecorderAvailable, backgroundUploadAvailable } = await import('../web/index.js')
  globalThis.window = { appshell: { platform: 'desktop', plugins: { NativeRecorder: { start() {}, readChunks() {} } } } }
  assert.equal(shellPlatform(), 'desktop')
  assert.equal(nativeRecorderAvailable(), true)
  assert.equal(backgroundUploadAvailable(), false)
  globalThis.window = { Capacitor: { getPlatform: () => 'ios', Plugins: {} } }
  assert.equal(shellPlatform(), 'ios')
  globalThis.window = {}
  assert.equal(shellPlatform(), 'web')
})

test('小程序：只识别真实标记/UA，不把微信浏览器或 JSSDK 当原生插件', async () => {
  const { shellPlatform, nativeRecorderAvailable, backgroundUploadAvailable } = await import('../web/index.js')
  globalThis.window = { __wxjs_environment: 'miniprogram' }
  assert.equal(shellPlatform(), 'miniprogram')
  assert.equal(nativeRecorderAvailable(), false)
  assert.equal(backgroundUploadAvailable(), false)
  globalThis.window = { navigator: { userAgent: 'MicroMessenger/8.0 miniProgram/wx123' } }
  assert.equal(shellPlatform(), 'miniprogram')
  globalThis.window = { navigator: { userAgent: 'MicroMessenger/8.0' }, wx: { miniProgram: {} } }
  assert.equal(shellPlatform(), 'web')
  globalThis.window.__wxjs_environment = 'miniprogram'
  assert.equal(shellPlatform(), 'miniprogram')
})

test('小程序：setMiniProgramShare 只在小程序里发送宿主页读取的固定消息', async () => {
  const { setMiniProgramShare } = await import('../web/index.js')
  const posted = []
  const wx = { miniProgram: { postMessage: message => posted.push(message) } }
  globalThis.window = { navigator: { userAgent: 'MicroMessenger/8.0' }, wx, location: { pathname: '/share/abc' } }
  assert.equal(setMiniProgramShare({ title: 'T', path: '/share/abc', imageUrl: null }), false)
  globalThis.window = { navigator: { userAgent: 'MicroMessenger/8.0 miniProgram/wx123' }, location: { pathname: '/share/abc' } }
  assert.equal(setMiniProgramShare(null), false)
  globalThis.window = { navigator: { userAgent: 'MicroMessenger/8.0 miniProgram/wx123' }, wx, location: { pathname: '/share/abc' } }
  assert.equal(setMiniProgramShare({ title: 'T', path: '/share/abc', imageUrl: null }), true)
  assert.equal(setMiniProgramShare(null), true)
  assert.deepEqual(posted, [
    { data: { type: 'appshell:share', pagePath: '/share/abc', share: { title: 'T', path: '/share/abc', imageUrl: null } } },
    { data: { type: 'appshell:share', pagePath: '/share/abc', share: null } },
  ])
  delete globalThis.window
})

test('AppControl.openUrl：网页降级，原生插件返回 opened', async () => {
  const { openUrl, setStatusBarScrim } = await import('../web/index.js')
  globalThis.window = {}
  assert.equal(await openUrl('https://example.com'), false)
  assert.equal(await setStatusBarScrim({ visible: true }), false)
  let opened
  let scrim
  globalThis.window = { Capacitor: { Plugins: {
    AppControl: { async openUrl(options) { opened = options; return { opened: true } } },
    StatusBarTheme: { async setScrim(options) { scrim = options } },
  } } }
  assert.equal(await openUrl('https://example.com/a'), true)
  assert.deepEqual(opened, { url: 'https://example.com/a' })
  assert.equal(await setStatusBarScrim({ enabled: true, color: '#000000' }), true)
  assert.deepEqual(scrim, { enabled: true, color: '#000000' })
  delete globalThis.window
})

test('小程序：openMiniProgramAction 只在小程序里跳到固定的通用动作页', async () => {
  const { openMiniProgramAction } = await import('../web/index.js')
  const opened = []
  const wx = { miniProgram: { navigateTo: options => opened.push(options.url) } }
  globalThis.window = { navigator: { userAgent: 'Mozilla/5.0' }, wx }
  assert.equal(openMiniProgramAction('copyText', 'x'), false)
  globalThis.window = { navigator: { userAgent: 'MicroMessenger/8.0 miniProgram/wx123' }, wx }
  assert.equal(openMiniProgramAction('previewImage', 'https://cdn.example.com/a.png?s=1'), true)
  assert.equal(openMiniProgramAction('copyText', 'https://example.com/download'), true)
  assert.equal(openMiniProgramAction('shareTimeline', { title: '周会', path: '/share/abc', imageUrl: null }), true)
  assert.equal(openMiniProgramAction('shareTimeline', { title: 'T', path: '/s', imageUrl: 'https://x.example/a.png' }), true)
  assert.throws(() => openMiniProgramAction('saveFile', 'x'), /未知/)
  assert.deepEqual(opened, [
    '/pages/web/preview-image/index?url=https%3A%2F%2Fcdn.example.com%2Fa.png%3Fs%3D1',
    '/pages/web/copy-text/index?text=https%3A%2F%2Fexample.com%2Fdownload',
    '/pages/web/share-timeline/index?title=%E5%91%A8%E4%BC%9A&path=%2Fshare%2Fabc',
    '/pages/web/share-timeline/index?title=T&path=%2Fs&image=https%3A%2F%2Fx.example%2Fa.png',
  ])
  delete globalThis.window
})

// ─── 通用能力组 v1（共享契约）──────────────────────────────────

// 可用性检查只看插件上对应方法是否存在。
const NEW_AVAILABILITY = {
  clipboardAvailable: ['Clipboard', 'writeText'],
  localNotificationsAvailable: ['LocalNotifications', 'schedule'],
  secureStorageAvailable: ['SecureStorage', 'get'],
  networkAvailable: ['Network', 'getStatus'],
  barcodeScannerAvailable: ['BarcodeScanner', 'scan'],
  biometricsAvailable: ['Biometrics', 'authenticate'],
  audioPlayerAvailable: ['AudioPlayer', 'load'],
  imagePickerAvailable: ['ImagePicker', 'pick'],
  geolocationAvailable: ['Geolocation', 'getCurrent'],
  screenAvailable: ['Screen', 'setKeepAwake'],
  hapticsAvailable: ['Haptics', 'impact'],
  privacyScreenAvailable: ['PrivacyScreen', 'setEnabled'],
  fileSaverAvailable: ['FileSaver', 'save'],
}

// 每个插件都用一个 Proxy 记录调用；未实现的方法也当函数返回，便于统一验证透传。
function recordingPlugins(names) {
  const calls = []
  const plugins = {}
  for (const name of names) {
    plugins[name] = new Proxy({}, {
      get(_target, method) {
        if (method === 'addListener') {
          return async (event, callback) => {
            calls.push([name, 'addListener', event])
            return { remove: async () => {} }
          }
        }
        return async options => {
          calls.push([name, method, options])
          return { plugin: name, method }
        }
      },
    })
  }
  return { plugins, calls }
}

const NEW_PLUGIN_NAMES = [...new Set(Object.values(NEW_AVAILABILITY).map(([name]) => name))]

test('通用能力组：无壳时 13 个 xxxAvailable() 同步返回 false，有插件方法才为 true', async () => {
  const api = await import('../web/index.js')
  globalThis.window = {}
  for (const name of Object.keys(NEW_AVAILABILITY)) assert.equal(api[name](), false, name)
  globalThis.window = { Capacitor: { Plugins: {} } }
  for (const name of Object.keys(NEW_AVAILABILITY)) assert.equal(api[name](), false, name)

  globalThis.window = { Capacitor: { Plugins: { Clipboard: {} } } }
  assert.equal(api.clipboardAvailable(), false)
  globalThis.window = { Capacitor: { Plugins: { Clipboard: { writeText() {} } } } }
  assert.equal(api.clipboardAvailable(), true)
  // 桌面壳的插件挂在 window.appshell.plugins
  globalThis.window = { appshell: { platform: 'desktop', plugins: { AudioPlayer: { load() {} } } } }
  assert.equal(api.audioPlayerAvailable(), true)
  delete globalThis.window
})

test('通用能力组：插件不可用时方法抛统一文案', async () => {
  const api = await import('../web/index.js')
  globalThis.window = {}
  const calls = [
    ['Clipboard', 'clipboard', () => api.writeClipboardText('x')],
    ['LocalNotifications', 'localNotifications', () => api.scheduleLocalNotification({ id: 'n', title: 't', body: 'b', at: Date.now() + 1000 })],
    ['SecureStorage', 'secureStorage', () => api.secureStorageGet('k')],
    ['Network', 'network', () => api.networkStatus()],
    ['BarcodeScanner', 'barcodeScanner', () => api.scanBarcode({})],
    ['Biometrics', 'biometrics', () => api.authenticateBiometric({ reason: 'r' })],
    ['AudioPlayer', 'audioPlayer', () => api.playAudio('a')],
    ['ImagePicker', 'imagePicker', () => api.pickImages()],
    ['Geolocation', 'geolocation', () => api.getCurrentPosition()],
    ['Screen', 'screen', () => api.setKeepAwake(true)],
    ['Haptics', 'haptics', () => api.hapticImpact('light')],
    ['PrivacyScreen', 'privacyScreen', () => api.setPrivacyScreenEnabled(true)],
    ['FileSaver', 'fileSaver', () => api.saveFile({ name: 'a.txt', mime: 'text/plain', data: '' })],
  ]
  for (const [plugin, capability, call] of calls) {
    assert.throws(call, error => error instanceof Error &&
      error.message === `${plugin} 不可用：当前壳没有启用 ${capability} 能力`, plugin)
  }
  assert.throws(() => api.openExternalUrl('https://example.com'), error => error instanceof Error &&
    error.message === 'AppControl 不可用：当前壳没有启用 AppControl 能力')
  delete globalThis.window
})

test('通用能力组：事件插件不存在时返回空 handle', async () => {
  const api = await import('../web/index.js')
  globalThis.window = {}
  const subscriptions = [
    () => api.onLocalNotification(() => {}),
    () => api.onNetworkChange(() => {}),
    () => api.onAudioStatus(() => {}),
    () => api.onPosition(() => {}),
    () => api.onCaptureChanged(() => {}),
  ]
  for (const subscribe of subscriptions) {
    const handle = await subscribe()
    assert.equal(typeof handle.remove, 'function')
    await handle.remove()
  }
  delete globalThis.window
})

test('通用能力组：有插件时按契约透传参数与事件名', async () => {
  const api = await import('../web/index.js')
  const { plugins, calls } = recordingPlugins([...NEW_PLUGIN_NAMES, 'AppControl'])
  globalThis.window = { Capacitor: { Plugins: plugins } }
  const last = () => calls[calls.length - 1]

  await api.writeClipboardText('hi')
  assert.deepEqual(last(), ['Clipboard', 'writeText', { text: 'hi' }])
  await api.readClipboardText()
  assert.deepEqual(last(), ['Clipboard', 'readText', undefined])
  await api.writeClipboardImage({ data: 'aGk=', mime: 'image/png' })
  assert.deepEqual(last(), ['Clipboard', 'writeImage', { data: 'aGk=', mime: 'image/png' }])
  await api.readClipboardImage()
  assert.deepEqual(last(), ['Clipboard', 'readImage', undefined])

  await api.requestLocalNotificationPermission()
  assert.deepEqual(last(), ['LocalNotifications', 'request', undefined])
  await api.scheduleLocalNotification({ id: 'n1', title: 't', body: 'b', at: 1, data: { k: 'v' } })
  assert.deepEqual(last(), ['LocalNotifications', 'schedule', { id: 'n1', title: 't', body: 'b', at: 1, data: { k: 'v' } }])
  await api.cancelLocalNotification('n1')
  assert.deepEqual(last(), ['LocalNotifications', 'cancel', { id: 'n1' }])
  await api.cancelAllLocalNotifications()
  assert.deepEqual(last(), ['LocalNotifications', 'cancelAll', undefined])
  await api.listLocalNotifications()
  assert.deepEqual(last(), ['LocalNotifications', 'list', undefined])
  await api.onLocalNotification(() => {})
  assert.deepEqual(last(), ['LocalNotifications', 'addListener', 'notification'])

  await api.secureStorageGet('k')
  assert.deepEqual(last(), ['SecureStorage', 'get', { key: 'k' }])
  await api.secureStorageSet('k', 'v')
  assert.deepEqual(last(), ['SecureStorage', 'set', { key: 'k', value: 'v' }])
  await api.secureStorageRemove('k')
  assert.deepEqual(last(), ['SecureStorage', 'remove', { key: 'k' }])
  await api.secureStorageClear()
  assert.deepEqual(last(), ['SecureStorage', 'clear', undefined])

  await api.networkStatus()
  assert.deepEqual(last(), ['Network', 'getStatus', undefined])
  await api.onNetworkChange(() => {})
  assert.deepEqual(last(), ['Network', 'addListener', 'change'])

  await api.scanBarcode()
  assert.deepEqual(last(), ['BarcodeScanner', 'scan', {}])
  await api.scanBarcode({ torch: true })
  assert.deepEqual(last(), ['BarcodeScanner', 'scan', { torch: true }])

  await api.authenticateBiometric({ reason: '解锁', title: 'T', subtitle: 'S', cancelLabel: '取消' })
  assert.deepEqual(last(), ['Biometrics', 'authenticate', { reason: '解锁', title: 'T', subtitle: 'S', cancelLabel: '取消' }])

  await api.loadAudio({ url: 'https://example.com/a.mp3', headers: { A: 'b' }, autoplay: true, loop: false })
  assert.deepEqual(last(), ['AudioPlayer', 'load', { url: 'https://example.com/a.mp3', headers: { A: 'b' }, autoplay: true, loop: false }])
  await api.playAudio('a1')
  assert.deepEqual(last(), ['AudioPlayer', 'play', { id: 'a1' }])
  await api.pauseAudio('a1')
  assert.deepEqual(last(), ['AudioPlayer', 'pause', { id: 'a1' }])
  await api.seekAudio('a1', 1500)
  assert.deepEqual(last(), ['AudioPlayer', 'seek', { id: 'a1', positionMs: 1500 }])
  await api.stopAudio('a1')
  assert.deepEqual(last(), ['AudioPlayer', 'stop', { id: 'a1' }])
  await api.setAudioVolume('a1', 0.5)
  assert.deepEqual(last(), ['AudioPlayer', 'setVolume', { id: 'a1', volume: 0.5 }])
  await api.audioStatus('a1')
  assert.deepEqual(last(), ['AudioPlayer', 'getStatus', { id: 'a1' }])
  await api.onAudioStatus(() => {})
  assert.deepEqual(last(), ['AudioPlayer', 'addListener', 'status'])

  await api.pickImages({ source: 'library', limit: 2, mediaType: 'image' })
  assert.deepEqual(last(), ['ImagePicker', 'pick', { source: 'library', limit: 2, mediaType: 'image' }])

  await api.getCurrentPosition({ timeoutMs: 5000, highAccuracy: false })
  assert.deepEqual(last(), ['Geolocation', 'getCurrent', { timeoutMs: 5000, highAccuracy: false }])
  await api.watchPosition()
  assert.deepEqual(last(), ['Geolocation', 'watch', undefined])
  await api.clearWatchPosition('w1')
  assert.deepEqual(last(), ['Geolocation', 'clearWatch', { id: 'w1' }])
  await api.onPosition(() => {})
  assert.deepEqual(last(), ['Geolocation', 'addListener', 'position'])

  await api.setKeepAwake(true)
  assert.deepEqual(last(), ['Screen', 'setKeepAwake', { enabled: true }])
  await api.setScreenOrientation('landscape')
  assert.deepEqual(last(), ['Screen', 'setOrientation', { orientation: 'landscape' }])
  await api.setFullScreen(false)
  assert.deepEqual(last(), ['Screen', 'setFullscreen', { enabled: false }])

  await api.hapticImpact('heavy')
  assert.deepEqual(last(), ['Haptics', 'impact', { style: 'heavy' }])
  await api.hapticNotification('success')
  assert.deepEqual(last(), ['Haptics', 'notification', { type: 'success' }])
  await api.vibrateDevice(50)
  assert.deepEqual(last(), ['Haptics', 'vibrate', { durationMs: 50 }])

  await api.setPrivacyScreenEnabled(true)
  assert.deepEqual(last(), ['PrivacyScreen', 'setEnabled', { enabled: true }])
  await api.onCaptureChanged(() => {})
  assert.deepEqual(last(), ['PrivacyScreen', 'addListener', 'captureChanged'])

  await api.saveFile({ name: 'a.txt', mime: 'text/plain', data: 'aGk=' })
  assert.deepEqual(last(), ['FileSaver', 'save', { name: 'a.txt', mime: 'text/plain', data: 'aGk=' }])

  await api.openExternalUrl('https://example.com/a')
  assert.deepEqual(last(), ['AppControl', 'openUrl', { url: 'https://example.com/a' }])
  await api.shareContent({ text: 't', url: 'https://example.com', files: [{ name: 'a', mime: 'image/png', data: 'aGk=' }] })
  assert.deepEqual(last(), ['AppControl', 'share', { text: 't', url: 'https://example.com', files: [{ name: 'a', mime: 'image/png', data: 'aGk=' }] }])
  await api.takePendingLinks()
  assert.deepEqual(last(), ['AppControl', 'takePendingLinks', undefined])

  delete globalThis.window
})

test('appInfo：优先 AppControl.getInfo，回退 window.appshell.info，都没有返回 null', async () => {
  const { appInfo } = await import('../web/index.js')
  const info = { appVersion: '1.0.0', build: 3, platform: 'ios', osVersion: '18.0', arch: 'arm64', deviceModel: null }
  globalThis.window = {
    Capacitor: { Plugins: { AppControl: { async getInfo() { return info } } } },
    appshell: { info: { appVersion: 'fallback' } },
  }
  assert.deepEqual(await appInfo(), info)
  globalThis.window = { appshell: { info: { appVersion: 'fallback' } } }
  assert.deepEqual(await appInfo(), { appVersion: 'fallback' })
  globalThis.window = {}
  assert.equal(await appInfo(), null)
  delete globalThis.window
})
