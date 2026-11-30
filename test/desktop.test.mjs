import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import { builderConfig, desktopResourceFiles, desktopShellJson, macUsageDescriptions, signingForOs, withExtensionPreload } from '../src/desktop.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const site = require('../templates/desktop/lib/site.js')
const store = require('../templates/desktop/lib/store.js')
const upload = require('../templates/desktop/lib/upload.js')
const webm = require('../templates/desktop/lib/webm.js')
const { createSystemShell, normalizeUnloadPrompt } = require('../templates/desktop/lib/system.js')
const example = () => JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
/** 涉及 pre / prod 的用例仍用历史多环境配置，不依赖 Demo 的当前环境数量。 */
const multiExample = () => JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/demo-multi-env/appshell.config.json'), 'utf8'))

test('SystemShell：每个可信窗口用同一份 unload prompt 覆盖页面 veto', () => {
  const handlers = {}
  const calls = []
  const window = {
    webContents: { on(name, handler) { handlers[name] = handler } },
    on() {},
  }
  const electron = {
    Tray: function Tray() {},
    Menu: { buildFromTemplate() { return {} } },
    nativeImage: { createFromPath() { return { resize() { return this }, setTemplateImage() {} } } },
    shell: { openExternal: async () => {} },
    app: { quit() {}, dock: null },
    dialog: { showMessageBoxSync(_window, options) { calls.push(options); return 1 }, showMessageBox: async () => ({ response: 0 }) },
  }
  const system = createSystemShell({
    electron, appName: 'Test', trayIcon: '/tmp/icon.png', trayTemplateIcon: null,
    mainWindow: () => window, send() {}, isQuitting: () => false, onMenuLabels() {},
  })
  system.attach(window)
  system.register({ handle(channel, handler) { handlers[channel] = handler } })
  handlers['appshell:system:setUnloadPrompt']({ message: 'Unsaved work', detail: 'Details', cancelLabel: 'Stay', confirmLabel: 'Leave' })
  const event = { preventDefault() { this.prevented = true } }
  handlers['will-prevent-unload'](event)
  assert.equal(event.prevented, true)
  assert.deepEqual(calls[0], { type: 'warning', buttons: ['Stay', 'Leave'], defaultId: 0, cancelId: 0, message: 'Unsaved work', detail: 'Details' })
  handlers['appshell:system:setUnloadPrompt'](null)
  const noPrompt = {}
  handlers['will-prevent-unload'](noPrompt)
  assert.equal(noPrompt.prevented, undefined)
  assert.throws(() => normalizeUnloadPrompt({ message: 'x', cancelLabel: 'Stay' }), /confirmLabel/)
})

test('配置：desktop 与各环境的 desktop 段联动', () => {
  const config = parseConfig(multiExample(), '/repo')
  assert.equal(environment(config, 'prod').desktop.apiTarget, 'https://example.com')
  const noDesktop = example(); noDesktop.desktop = null
  assert.throws(() => parseConfig(noDesktop, '/repo'), /没有配置 desktop 时必须写 null/)
  for (const env of Object.values(noDesktop.environments)) env.desktop = null
  assert.throws(() => parseConfig(noDesktop, '/repo'), /systemAudio 目前只有桌面实现/)
  noDesktop.capabilities = noDesktop.capabilities.filter(name => name !== 'systemAudio')
  assert.doesNotThrow(() => parseConfig(noDesktop, '/repo'))
  const httpApi = example(); httpApi.environments.test.desktop.apiTarget = 'http://api.example.com'
  assert.throws(() => parseConfig(httpApi, '/repo'), /必须 https/)
})

test('生成：只带桌面已实现的能力组，mac 权限文案复用 iOS', () => {
  const config = parseConfig(example(), '/repo')
  const env = environment(config, 'test')
  const shell = desktopShellJson(config, env, { debug: false })
  assert.deepEqual(shell.capabilities, config.capabilities.filter(c => ['recording', 'backgroundUpload', 'hotUpdate', 'windows', 'system', 'systemAudio'].includes(c)))
  assert.equal(shell.recordingDirectory, 'Demo/Recordings')
  assert.ok(shell.capabilities.includes('hotUpdate') && !shell.capabilities.includes('wechat'))
  assert.deepEqual(shell.hotUpdate, { latestPath: '/app/releases/latest?platform=desktop-webbundle', endpointPrefix: '/__demo', apply: 'next-launch' })
  assert.equal(shell.apiTarget, 'https://example.com')
  assert.deepEqual(Object.keys(macUsageDescriptions(config)), ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription', 'NSAudioCaptureUsageDescription'])
  const builder = builderConfig(config, { debug: false, targets: { mac: [], win: [] } })
  assert.deepEqual(builder.protocols, [{ name: 'Demo', schemes: ['demo-oauth'] }])
  assert.equal(builder.mac.identity, null)
})

test('桌面外壳参数：开发者工具按环境、托盘图标、旧外壳升级', () => {
  const config = parseConfig(multiExample(), '/repo')
  const test = desktopShellJson(config, environment(config, 'test'), { debug: false })
  const prod = desktopShellJson(config, environment(config, 'prod'), { debug: false })
  assert.equal(test.devTools, true)
  assert.equal(prod.devTools, false)
  assert.equal(desktopShellJson(config, environment(config, 'prod'), { debug: true }).devTools, true, 'Debug 包总是带开发者工具')
  assert.equal(prod.backgroundColor, config.theme.startupBackground)
  assert.equal(prod.trayIcons, true)
  assert.equal(prod.legacySitePortFile, 'local-site-port')
  assert.equal(prod.installReceipt, '../.demo-installation.json')
  assert.deepEqual(desktopResourceFiles(config.desktop),
    { icon: 'icon.png', tray: 'tray.png', trayTemplate: 'trayIconTemplate.png', trayTemplate2x: 'trayIconTemplate@2x.png' })
  assert.deepEqual(desktopResourceFiles({ ...config.desktop, tray: null }), { icon: 'icon.png' })
  const files = builderConfig(config, { debug: false, targets: { mac: [], win: [] } }).files
  assert.ok(files.includes('trayTemplate.png') && files.includes('trayTemplate@2x.png') && files.includes('lib/**'))

  const missingDevTools = example(); delete missingDevTools.environments.test.desktop.devTools
  assert.throws(() => parseConfig(missingDevTools, '/repo'), /environments\.test\.desktop\.devTools: 缺失/)
  const badTray = example(); badTray.desktop.tray.icon = '../tray.png'
  assert.throws(() => parseConfig(badTray, '/repo'), /desktop\.tray\.icon/)
  for (const bad of ['appshell-site-port', '.hidden', 'a/b']) {
    const raw = example(); raw.desktop.legacySitePortFile = bad
    assert.throws(() => parseConfig(raw, '/repo'), /desktop\.legacySitePortFile/, bad)
  }
  for (const bad of ['/abs.json', '../../x.json', 'x.txt', '../a/b.json']) {
    const raw = example(); raw.desktop.installReceipt = bad
    assert.throws(() => parseConfig(raw, '/repo'), /desktop\.installReceipt/, bad)
  }
  const none = example(); none.desktop.legacySitePortFile = null; none.desktop.installReceipt = null
  assert.doesNotThrow(() => parseConfig(none, '/repo'))
  const missing = example(); delete missing.desktop.installReceipt
  assert.throws(() => parseConfig(missing, '/repo'), /desktop\.installReceipt: 缺失/)
})

test('业务扩展：随包带上、二进制不进 asar、预加载只在主窗口执行', () => {
  const withExtension = () => {
    const raw = example()
    raw.desktop.extension = { command: ['node', 'build-extension.mjs'], dir: 'desktop/extension', asarUnpack: ['bin/**'] }
    return raw
  }
  const config = parseConfig(withExtension(), '/repo')
  const env = environment(config, 'test')
  assert.equal(desktopShellJson(config, env, { debug: false }).extension, true)
  assert.equal(desktopShellJson(config, env, { debug: false }).publicOrigin, 'https://example.com')
  const builder = builderConfig(config, { debug: false, targets: { mac: [], win: [] } })
  assert.ok(builder.files.includes('extension/**'))
  // 外壳自带的 audiotee（systemAudio）与业务扩展声明的二进制都不进 asar
  assert.deepEqual(builder.asarUnpack, ['bin/**', 'extension/bin/**'])
  assert.ok(builder.files.includes('bin/**'))
  assert.equal(builder.afterPack, 'build/after-pack.cjs')
  const merged = withExtensionPreload('const shell = 1', 'window.__ext = true')
  assert.match(merged, /^const shell = 1/)
  assert.match(merged, /if \(!process\.argv\.includes\('--appshell-window-id=main'\)\) return\nwindow\.__ext = true/)
  assert.doesNotThrow(() => new Function('process', merged))

  const none = withExtension(); none.desktop.extension = null
  const plain = parseConfig(none, '/repo')
  assert.equal(desktopShellJson(plain, environment(plain, 'test'), { debug: false }).extension, false)
  const plainBuilder = builderConfig(plain, { debug: false, targets: { mac: [], win: [] } })
  assert.ok(!plainBuilder.files.includes('extension/**'))
  assert.deepEqual(plainBuilder.asarUnpack, ['bin/**'])
  const bare = withExtension(); bare.desktop.extension = null; bare.capabilities = bare.capabilities.filter(name => name !== 'systemAudio')
  const bareBuilder = builderConfig(parseConfig(bare, '/repo'), { debug: false, targets: { mac: [], win: [] } })
  assert.ok(!('asarUnpack' in bareBuilder) && !bareBuilder.files.includes('bin/**'))

  const missing = withExtension(); delete missing.desktop.extension
  assert.throws(() => parseConfig(missing, '/repo'), /desktop\.extension/)
  const escape = withExtension(); escape.desktop.extension.dir = '../outside'
  assert.throws(() => parseConfig(escape, '/repo'), /仓库内的相对路径/)
  const badKey = withExtension(); badKey.desktop.mac.localizedUsageDescriptions.zh_CN.Microphone = 'x'
  assert.throws(() => parseConfig(badKey, '/repo'), /localizedUsageDescriptions/)
})

test('签名：默认不签；环境变量给了证书才签', () => {
  const config = parseConfig(example(), '/repo')
  const targets = { mac: [], win: [] }
  const unsigned = builderConfig(config, { debug: false, targets, signing: {} })
  assert.equal(unsigned.mac.identity, null)
  assert.ok(!('signtoolOptions' in unsigned.win))
  const signed = builderConfig(config, { debug: false, targets, signing: { macIdentity: 'Example Co (ABCDE12345)', winCertSha1: 'a'.repeat(40) } })
  assert.equal(signed.mac.identity, 'Example Co (ABCDE12345)')
  assert.equal(signed.forceCodeSigning, true)
  assert.equal(signed.win.signtoolOptions.certificateSha1, 'a'.repeat(40))
  assert.throws(() => builderConfig(config, { debug: false, targets, signing: { winCertSha1: 'nope' } }), /40 位/)
})

test('签名：只带目标系统的证书，另一系统的证书不让 forceCodeSigning 误伤', () => {
  const config = parseConfig(example(), '/repo')
  const both = { macIdentity: 'Example Co (ABCDE12345)', winCertSha1: 'a'.repeat(40) }
  assert.deepEqual(signingForOs(both, 'darwin'), { macIdentity: 'Example Co (ABCDE12345)' })
  assert.deepEqual(signingForOs(both, 'win32'), { winCertSha1: 'a'.repeat(40) })
  assert.deepEqual(signingForOs({ macIdentity: 'X' }, 'win32'), {})
  assert.equal(builderConfig(config, {
    debug: false, targets: { mac: [], win: [] }, signing: signingForOs({ macIdentity: 'Example Co (ABCDE12345)' }, 'win32'),
  }).forceCodeSigning, undefined)
})

test('afterPack：.strings 转义先反斜杠后引号', () => {
  const { serializeStrings } = require('../templates/desktop/build/after-pack.cjs')
  assert.equal(serializeStrings({ NSMicrophoneUsageDescription: 'a "b" \\ c' }), '"NSMicrophoneUsageDescription" = "a \\"b\\" \\\\ c";\n')
})

test('afterPack：Windows 熔丝在输出目录内翻转，路径不含 .appshell（@electron/fuses 见 .app 就当 mac 包）', async () => {
  const { flipFuses } = require('../templates/desktop/build/after-pack.cjs')
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-fuse-.appshell-'))
  const calls = []
  const packager = { addElectronFuses: async (context, config) => calls.push({ appOutDir: context.appOutDir, cwd: fs.realpathSync(process.cwd()), config }) }
  const cwd = process.cwd()
  await flipFuses({ electronPlatformName: 'win32', appOutDir: outDir, packager }, { version: '1' })
  assert.equal(process.cwd(), cwd, '翻转后恢复原工作目录')
  assert.deepEqual(calls[0], { appOutDir: '.', cwd: fs.realpathSync(outDir), config: { version: '1' } })
  const macOut = path.join(outDir, 'mac-arm64')
  await flipFuses({ electronPlatformName: 'darwin', appOutDir: macOut, packager }, { version: '1' })
  assert.equal(calls[1].appOutDir, macOut, 'mac 用 .app 包内路径，保持原样')
  await assert.rejects(flipFuses({ electronPlatformName: 'win32', appOutDir: outDir, packager: { addElectronFuses: async () => { throw new Error('boom') } } }, {}), /boom/)
  assert.equal(process.cwd(), cwd, '失败时也恢复原工作目录')
  fs.rmSync(outDir, { recursive: true, force: true })
})

test('本地站点：没有启动口令一律 403，口令不往上游递，CORS 头被掐掉', async () => {
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-web-'))
  fs.writeFileSync(path.join(webRoot, 'index.html'), '<html>ok</html>')
  fs.mkdirSync(path.join(webRoot, 'assets'))
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-ud-'))
  const local = await site.startLocalSite({ webRoot: () => webRoot, apiPath: '/api/v1', apiTarget: 'https://127.0.0.1:1', userDataDir })
  const get = (url, cookie) => new Promise(resolve => {
    http.get(`${local.origin}${url}`, { headers: cookie ? { cookie } : {} }, res => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
  })
  try {
    assert.equal((await get('/')).status, 403)
    assert.equal((await get('/', `${site.NONCE_COOKIE}=wrong`)).status, 403)
    const cookie = `${site.NONCE_COOKIE}=${local.nonce}`
    assert.equal((await get('/', cookie)).body, '<html>ok</html>')
    assert.equal((await get('/timeline?id=1', cookie)).body, '<html>ok</html>')
    assert.equal((await get('/assets/missing.js', cookie)).status, 404)
    assert.equal((await get('/..%2f..%2fetc/passwd', cookie)).status, 403)
    assert.equal((await get('/api/v1/x', cookie)).status, 502)
    assert.equal(fs.readFileSync(path.join(userDataDir, 'appshell-site-port'), 'utf8'), new URL(local.origin).port)
  } finally {
    local.server.close()
  }
  assert.equal(site.stripNonceCookie(`a=1; ${site.NONCE_COOKIE}=x; b=2`), 'a=1; b=2')
  assert.equal(site.stripNonceCookie(`${site.NONCE_COOKIE}=x`), undefined)
  assert.deepEqual(site.sanitizeResponseHeaders({ 'Access-Control-Allow-Origin': '*', etag: 'x' }), { etag: 'x' })
  assert.equal(site.isApiPath('/api/v1?x', '/api/v1'), true)
  assert.equal(site.isApiPath('/api/v10/x', '/api/v1'), false)
})

test('录音落盘：分页补拉、确认删除、拒绝路径穿越', async () => {
  const dirRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-rec-'))
  const { id, dir } = await store.createSession(dirRoot)
  for (let seq = 1; seq <= 5; seq++) await store.writeChunk(dir, seq, Buffer.from([seq, 0]))
  await store.writeMeta(dir, { sessionId: id, lastSeq: 5, sampleRate: 16000 })
  const page = await store.readChunks(store.sessionDir(dirRoot, id.toLowerCase()), 0, 2)
  assert.deepEqual(page.chunks.map(c => c.seq), [1, 2])
  assert.equal(page.hasMore, true)
  assert.equal(await store.deleteChunks(dir, 3), 3)
  assert.deepEqual((await store.readChunks(dir, 0, 10)).chunks.map(c => c.seq), [4, 5])
  assert.throws(() => store.sessionDir(dirRoot, '../etc'), /invalid sessionId/)
  assert.equal(store.level(Buffer.from([0x00, 0x80])), 1)
})

test('后台上传：只收 https（Debug 允许回环 http）、只收数据目录内文件、只重试暂时性错误', () => {
  assert.equal(upload.allowedUrl('https://oss.example.com/a', false), true)
  assert.equal(upload.allowedUrl('http://127.0.0.1:19196/a', false), false)
  assert.equal(upload.allowedUrl('http://127.0.0.1:19196/a', true), true)
  assert.equal(upload.allowedUrl('http://example.com/a', true), false)
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-data-'))
  fs.writeFileSync(path.join(data, 'rec.webm'), 'x')
  assert.ok(upload.resolveSource(path.join(data, 'rec.webm'), [data]).endsWith('rec.webm'))
  assert.ok(upload.resolveSource(path.join(data, 'rec.webm'), data).endsWith('rec.webm'), '单个字符串仍按一个根处理')
  assert.throws(() => upload.resolveSource('/etc/hosts', [data]), /inside the app data directory/)
  // 只认外壳自己的录音目录：数据目录里的其他文件（Cookie 等）不能借上传带出去。
  const recordings = path.join(data, 'appshell-recordings')
  fs.mkdirSync(recordings)
  fs.writeFileSync(path.join(recordings, 'r.webm'), 'x')
  fs.writeFileSync(path.join(data, 'Cookies'), 'x')
  assert.ok(upload.resolveSource(path.join(recordings, 'r.webm'), [recordings]).endsWith('r.webm'))
  assert.throws(() => upload.resolveSource(path.join(data, 'Cookies'), [recordings]), /inside the app data directory/)
  // 根列表里不存在的目录忽略，不抛错
  assert.ok(upload.resolveSource(path.join(recordings, 'r.webm'), [path.join(data, 'nope'), recordings]).endsWith('r.webm'))
  assert.equal(upload.retryable(503), true)
  assert.equal(upload.retryable(403), false)
  assert.equal(upload.validHeaderName('Content-Length'), false)
})

test('后台上传：请求头值不许带控制字符 / 非 Latin-1；坏记录只记一次失败，不抛未处理的 rejection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-upload-'))
  const handlers = {}
  const uploader = upload.createUploader({
    root: path.join(dir, 'uploads'), allowedRoots: [], debug: true,
    guard: { handle: (channel, handler) => { handlers[channel] = handler } },
    emit: () => {},
  })
  try {
    await uploader.resume()
    const enqueue = options => handlers['appshell:upload:enqueue'](options)
    const base = { url: 'https://example.com/a', method: 'PUT', file: { data: Buffer.from('x').toString('base64') } }
    // CR/LF：写进请求头会把一次上传撕成两截（请求走私），直接拒。
    await assert.rejects(enqueue({ ...base, headers: { 'Content-Type': 'text/plain', 'X-Test': 'a\r\nInjected: 1' } }), /invalid header X-Test/)
    // 非 Latin-1 字符同样拒。
    await assert.rejects(enqueue({ ...base, headers: { 'Content-Type': 'text/plain', 'X-Test': '预算' } }), /invalid header X-Test/)

    // 旧版本留下的坏记录（非法 URL）：run 把它记成一次失败，而不是抛成未处理的 rejection。
    fs.writeFileSync(path.join(dir, 'bad.bin'), 'x')
    fs.writeFileSync(path.join(dir, 'uploads', 'bad.json'), JSON.stringify({
      id: 'bad', url: 'not a url', method: 'PUT', headers: { 'content-type': 'text/plain' },
      source: path.join(dir, 'bad.bin'), staged: false, label: '', state: 'queued', sent: 0, total: 1,
      attempts: 0, maxAttempts: 1, responseHeaders: {}, createdAt: new Date().toISOString(),
    }))
    await uploader.resume()
    let state = null
    for (let i = 0; i < 100; i++) {
      state = await handlers['appshell:upload:get']({ id: 'bad' })
      if (state.state === 'failed') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(state.state, 'failed')
    assert.equal(state.attempts, 1)
  } finally {
    uploader.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('WebM 补时长：插入 Duration、幂等、不认识的结构原样返回', () => {
  const el = (id, content) => Buffer.concat([Buffer.from(id), webm.encodeSize(content.length), content])
  const info = el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40])))
  const cluster = Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
  const segment = Buffer.concat([Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), info, cluster])
  const file = Buffer.concat([el([0x1a, 0x45, 0xdf, 0xa3], Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d])), segment])
  const fixed = webm.fixDuration(file, 1500)
  assert.notEqual(fixed, file)
  const at = fixed.indexOf(Buffer.from([0x44, 0x89, 0x88]))
  assert.ok(at > 0)
  assert.equal(fixed.readDoubleBE(at + 3), 1500)
  assert.equal(webm.fixDuration(fixed, 1500), fixed)
  const garbage = Buffer.from('not a webm')
  assert.equal(webm.fixDuration(garbage, 1), garbage)
})

test('Linux AppImage: x64 AppImage target, no audiotee / systemAudio, desktop name synced', async () => {
  const { builderConfig: build, desktopShellJson: shellJson, desktopCapabilities, linuxExecutableName } = await import('../src/desktop.mjs')
  const config = parseConfig(example(), '/repo')
  assert.ok(config.capabilities.includes('systemAudio'), 'fixture declares systemAudio')
  assert.ok(!desktopCapabilities(config, 'linux').includes('systemAudio'))
  assert.ok(desktopCapabilities(config, 'darwin').includes('systemAudio'))
  assert.ok(!shellJson(config, environment(config, 'test'), { debug: false, os: 'linux' }).capabilities.includes('systemAudio'))
  const targets = { mac: [], win: [], linux: [{ target: 'AppImage', arch: ['x64'] }] }
  const linux = build(config, { debug: false, targets, signing: {}, os: 'linux' })
  assert.deepEqual(linux.linux.target, [{ target: 'AppImage', arch: ['x64'] }])
  assert.equal(linux.linux.executableName, linuxExecutableName(config))
  assert.equal(linux.linux.syncDesktopName, true)
  assert.match(linux.appImage.artifactName, /\.AppImage$/)
  assert.ok(!linux.files.includes('bin/**'), 'Linux package carries no macOS audiotee binary')
  assert.equal(linux.forceCodeSigning, undefined)
  assert.equal(build(config, { debug: false, targets: { mac: [], win: [] } }).linux, undefined, 'no linux section unless a Linux target is built')
  assert.match(linuxExecutableName({ app: { name: 'Demo Beta!' } }), /^demo-beta$/)
})
