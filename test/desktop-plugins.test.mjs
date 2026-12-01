import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import { DESKTOP_CAPABILITIES, desktopShellJson } from '../src/desktop.mjs'

const require = createRequire(import.meta.url)
const { createSecureStorage } = require('../templates/desktop/lib/securestorage.js')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const template = name => fs.readFileSync(path.join(root, 'templates/desktop', name), 'utf8')
const example = () => JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))

const preload = template('preload.js')
const main = template('main.js')
// 每个能力的 register(guard) 在其 lib 模块里：handler 通道字符串在那里，main.js 只负责装配。
const LIB_FILES = {
  clipboard: 'clipboard.js',
  localNotifications: 'localnotifications.js',
  secureStorage: 'securestorage.js',
  network: 'network.js',
  biometrics: 'biometrics.js',
  imagePicker: 'imagepicker.js',
  screen: 'screencontrol.js',
  privacyScreen: 'privacyscreen.js',
  fileSaver: 'filesaver.js',
}
const lib = capability => template(`lib/${LIB_FILES[capability]}`)

// 桌面实现的 9 个通用能力组 → 插件名（与 web/index.js 的 plugins() 键一致）
const PLUGINS = {
  clipboard: 'Clipboard',
  localNotifications: 'LocalNotifications',
  secureStorage: 'SecureStorage',
  network: 'Network',
  biometrics: 'Biometrics',
  imagePicker: 'ImagePicker',
  screen: 'Screen',
  privacyScreen: 'PrivacyScreen',
  fileSaver: 'FileSaver',
}
// 桌面不实现的：不注册、不暴露
const UNSUPPORTED = ['barcodeScanner', 'audioPlayer', 'geolocation', 'haptics']

test('桌面能力：DESKTOP_CAPABILITIES 含 9 个通用能力组，不含仅手机端的能力', () => {
  for (const capability of Object.keys(PLUGINS)) {
    assert.ok(DESKTOP_CAPABILITIES.includes(capability), `DESKTOP_CAPABILITIES 缺 ${capability}`)
  }
  for (const capability of UNSUPPORTED) {
    assert.ok(!DESKTOP_CAPABILITIES.includes(capability), `DESKTOP_CAPABILITIES 不应含 ${capability}`)
  }
})

test('桌面生成：配置启用这些能力组后，desktop capabilities 包含它们', () => {
  const raw = example()
  raw.capabilities = [...raw.capabilities, ...Object.keys(PLUGINS)]
  const config = parseConfig(raw, '/repo')
  const shell = desktopShellJson(config, environment(config, 'test'), { debug: false })
  for (const capability of Object.keys(PLUGINS)) {
    assert.ok(shell.capabilities.includes(capability), `生成的 appshell.json 缺 ${capability}`)
  }
  for (const capability of UNSUPPORTED) {
    assert.ok(!shell.capabilities.includes(capability), `生成的 appshell.json 不应含 ${capability}`)
  }
})

test('桌面 preload：按 capabilities.includes 条件暴露每个插件与事件', () => {
  for (const [capability, plugin] of Object.entries(PLUGINS)) {
    assert.ok(preload.includes(`capabilities.includes('${capability}')`), `preload 缺 ${capability} 分支`)
    assert.ok(preload.includes(plugin), `preload 缺插件 ${plugin}`)
  }
  // 事件通道必须与 main.js / lib 模块一致
  const eventSources = [main, ...Object.keys(PLUGINS).map(lib)].join('\n')
  for (const channel of ['appshell:localnotifications:notification', 'appshell:network:change', 'appshell:privacyScreen:captureChanged']) {
    assert.ok(preload.includes(channel), `preload 缺事件通道 ${channel}`)
    assert.ok(eventSources.includes(channel), `main/lib 缺事件通道 ${channel}`)
  }
  // 桌面不实现的插件不出现在预加载里
  for (const capability of UNSUPPORTED) {
    assert.ok(!preload.includes(`capabilities.includes('${capability}')`), `preload 不应暴露 ${capability}`)
  }
})

test('桌面 main：每个能力组都装配，并在 lib 模块里注册 appshell:<cap>: handler', () => {
  for (const capability of Object.keys(PLUGINS)) {
    // main.js 初始化模块
    assert.ok(main.includes(`capabilities.includes('${capability}')`), `main 缺 ${capability} 装配`)
    // handler 在 lib/<cap>.js，经 guard.handle 注册
    const source = lib(capability)
    assert.ok(source.includes(`appshell:${capability}:`), `${LIB_FILES[capability]} 缺 appshell:${capability}: handler`)
    assert.ok(source.includes('guard.handle('), `${LIB_FILES[capability]} 未经 guard.handle 注册`)
  }
  for (const capability of UNSUPPORTED) {
    assert.ok(!main.includes(`appshell:${capability}:`), `main 不应注册 ${capability}`)
    assert.ok(!main.includes(`./lib/${capability}`), `main 不应引用 lib/${capability}`)
  }
  // 所有 handler 都经 guard.handle（可信窗口校验），不得新开裸 ipcMain.handle
  assert.equal(main.split('ipcMain.handle(').length - 1, 1, 'main.js 只应在 guard 里调用一次 ipcMain.handle')
})

test('桌面核心 AppControl / App：getInfo、takePendingLinks、share、openUrl 协议白名单', () => {
  assert.ok(preload.includes('takePendingLinks:'), 'preload 缺 AppControl.takePendingLinks')
  assert.ok(preload.includes("invoke('appshell:app:share'"), 'preload 缺 App.share')
  assert.ok(main.includes('appshell:app:share'), 'main 缺 appshell:app:share')
  assert.match(main, /UNSUPPORTED: 桌面端不支持系统分享/)
  for (const protocol of ['http:', 'https:', 'tel:', 'mailto:']) {
    assert.ok(main.includes(`'${protocol}'`), `openUrl 白名单缺 ${protocol}`)
  }
})

test('桌面 AppControl.getInfo 映射 AppInfo 契约，旧 App / app:info 保持不变', () => {
  // 旧 App 插件与主进程 handler 仍返回 shaped 旧对象
  assert.ok(preload.includes("getInfo: () => invoke('appshell:app:info')"), 'App.getInfo 应保持直通 appshell:app:info')
  assert.ok(main.includes("guard.handle('appshell:app:info'"), 'main 应保留 appshell:app:info')
  assert.ok(main.includes('version: app.getVersion()'), 'app:info 旧 version 字段不应改')
  assert.ok(main.includes('osVersion: runtimeInfo.osVersion'), 'app:info 旧 osVersion（内核版本）字段不应改')
  assert.ok(main.includes('systemVersion: runtimeInfo.systemVersion'), 'app:info 旧 systemVersion 字段不应改')

  // AppControl 把旧字段映射到契约 AppInfo：appVersion <- version，osVersion <- systemVersion，build 为数字 0
  const block = preload.slice(preload.indexOf('const AppControl = {'), preload.indexOf('// ─── 通用能力组 v1'))
  assert.ok(block.length > 0, '找不到 AppControl 定义')
  for (const field of ['appVersion: version', 'build: 0', "platform: 'desktop'", 'osVersion: systemVersion', 'arch,', 'deviceModel: null']) {
    assert.ok(block.includes(field), `AppControl.getInfo 映射缺 ${field}`)
  }
  assert.ok(!/appVersion:\s*parseInt/.test(block), 'build 不应从点分版本号截断')
})

test('桌面 preload 是合法的 CommonJS', () => {
  assert.doesNotThrow(() => new Function(preload))
  assert.ok(preload.startsWith("'use strict'"))
})

// ─── SecureStorage 行为：加密可用才写，失败不降级、不落盘 ───────────────

function fakeSafeStorage(overrides = {}) {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => Buffer.from(`enc:${value}`),
    decryptString: buffer => Buffer.from(buffer).toString().replace(/^enc:/, ''),
    ...overrides,
  }
}

function secureHandlers(safeStorage, userDataDir) {
  const handlers = new Map()
  createSecureStorage({ electron: { safeStorage }, userDataDir })
    .register({ handle: (channel, handler) => handlers.set(channel, handler) })
  return handlers
}

test('桌面 SecureStorage：safeStorage 可用时写密文并读回，磁盘不含明文', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-secure-'))
  try {
    const handlers = secureHandlers(fakeSafeStorage(), dir)
    assert.deepEqual(await handlers.get('appshell:secureStorage:set')({ key: 'token', value: 's3cret-value' }), { ok: true })
    const disk = fs.readFileSync(path.join(dir, 'secure-storage.json'), 'utf8')
    assert.ok(!disk.includes('s3cret-value'), '磁盘不能出现明文')
    assert.equal(JSON.parse(disk).entries.token.mode, 'enc')
    assert.deepEqual(await handlers.get('appshell:secureStorage:get')({ key: 'token' }), { value: 's3cret-value' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('桌面 SecureStorage：加密不可用 / 异常 / basic_text 时拒绝写且不落盘', async () => {
  const variants = {
    isEncryptionAvailableFalse: fakeSafeStorage({ isEncryptionAvailable: () => false }),
    isEncryptionAvailableThrows: fakeSafeStorage({ isEncryptionAvailable: () => { throw new Error('boom') } }),
    basicTextBackend: fakeSafeStorage({ getSelectedStorageBackend: () => 'basic_text' }),
    encryptStringThrows: fakeSafeStorage({ encryptString: () => { throw new Error('boom') } }),
  }
  for (const [name, safeStorage] of Object.entries(variants)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-secure-'))
    try {
      const handlers = secureHandlers(safeStorage, dir)
      await assert.rejects(handlers.get('appshell:secureStorage:set')({ key: 'token', value: 's3cret' }), /FAILED/, name)
      assert.equal(fs.existsSync(path.join(dir, 'secure-storage.json')), false, `${name}: 拒绝写时不应创建存储文件`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('桌面 SecureStorage：旧 base64 条目不作为安全数据返回，remove / clear 可清掉', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-secure-'))
  const file = path.join(dir, 'secure-storage.json')
  try {
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      entries: { legacy: { mode: 'b64', data: Buffer.from('plain-old').toString('base64') } },
    }))
    const handlers = secureHandlers(fakeSafeStorage(), dir)
    await assert.rejects(handlers.get('appshell:secureStorage:get')({ key: 'legacy' }), /base64|未加密/)
    assert.deepEqual(await handlers.get('appshell:secureStorage:remove')({ key: 'legacy' }), { ok: true })
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).entries, {})

    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { legacy: { mode: 'b64', data: 'eA==' } } }))
    const fresh = secureHandlers(fakeSafeStorage(), dir)
    assert.deepEqual(await fresh.get('appshell:secureStorage:clear')(), { ok: true })
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).entries, {})
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
