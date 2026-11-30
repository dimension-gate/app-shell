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
