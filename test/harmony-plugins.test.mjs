import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

import { parseConfig, environment } from '../src/config.mjs'
import {
  HARMONY_CAPABILITIES, HARMONY_UNSUPPORTED, harmonyCapabilityEnabled, harmonyPlugins, prebuildHarmony,
} from '../src/harmony.mjs'
import { HARMONY_BOOTSTRAP } from '../web/harmony.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const example = () => JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6360f8cfc0000003010100c9fe92ef0000000049454e44ae426082', 'hex')

const HARMONY_PLUGIN_NAMES = ['Clipboard', 'LocalNotifications', 'SecureStorage', 'Network', 'AudioPlayer',
  'ImagePicker', 'Geolocation', 'Screen', 'PrivacyScreen', 'FileSaver']
const NEW_CAPABILITIES = ['clipboard', 'localNotifications', 'secureStorage', 'network', 'audioPlayer',
  'imagePicker', 'geolocation', 'screen', 'privacyScreen', 'fileSaver']

function harmonyBlock(raw, capabilities = ['recording'], permissions = ['microphone']) {
  return {
    bundleName: 'com.example.shell', version: '1.2.3', versionCode: 7,
    targetSdkVersion: '26.0.0', compatibleSdkVersion: '6.1.1(24)', resources: 'appshell/harmony-res',
    web: { command: [process.execPath, 'build-web.mjs'], outDir: 'dist' },
    environments: Object.fromEntries(Object.keys(raw.environments).map(name => [name, {
      siteOrigin: `https://${name}.example.com`, buildEnv: { SITE_ENV: name },
    }])),
    apiPrefixes: ['/api'], capabilities, permissions,
    toolchainEnv: 'APPSHELL_TEST_HARMONY_TOOLCHAIN', signing: null,
    strings: { microphoneReason: '用于录音', errorTitle: '暂时无法打开', retryLabel: '重试' },
  }
}

// Global capabilities/permissions must cover whatever harmony.capabilities declares.
function withHarmony(configuration, mutate = () => {}) {
  const raw = example()
  const needed = new Set(configuration)
  raw.capabilities = [...new Set([...raw.capabilities, ...needed])]
  if (needed.has('localNotifications') && !raw.permissions.includes('notifications')) raw.permissions.push('notifications')
  if (needed.has('geolocation')) {
    if (!raw.permissions.includes('location')) raw.permissions.push('location')
    raw.ios.usageDescriptions.NSLocationWhenInUseUsageDescription = '定位'
  }
  raw.harmony = harmonyBlock(raw, [...new Set(['recording', ...configuration])], ['microphone'])
  mutate(raw)
  return raw
}

test('HARMONY_CAPABILITIES：recording + 10 个通用能力；条码/生物识别/触感仍不支持', () => {
  assert.deepEqual(HARMONY_CAPABILITIES, ['recording', ...NEW_CAPABILITIES])
  for (const capability of NEW_CAPABILITIES) {
    assert.ok(HARMONY_CAPABILITIES.includes(capability), capability)
    assert.ok(!HARMONY_UNSUPPORTED.includes(capability), capability)
  }
  for (const capability of ['barcodeScanner', 'biometrics', 'haptics', 'push', 'hotUpdate']) {
    assert.ok(HARMONY_UNSUPPORTED.includes(capability), capability)
  }
})

test('harmonyPlugins：全局与 harmony.capabilities 同时选中才编入，顺序稳定', () => {
  const config = { capabilities: ['recording', 'clipboard', 'network', 'screen', 'fileSaver'] }
  const harmony = { capabilities: ['recording', 'clipboard', 'screen', 'fileSaver'], permissions: ['microphone'] }
  assert.deepEqual(harmonyPlugins(config, harmony), ['App', 'Permissions', 'WebRecording', 'Clipboard', 'Screen', 'FileSaver'])
  assert.equal(harmonyCapabilityEnabled(config, harmony, 'network'), false, '全局声明但本端未选择')
  assert.equal(harmonyCapabilityEnabled({ capabilities: ['screen'] }, { capabilities: ['screen'] }, 'screen'), true)
  assert.equal(harmonyCapabilityEnabled({ capabilities: [] }, { capabilities: ['screen'] }, 'screen'), false, '本端选择但全局未声明')
  assert.deepEqual(harmonyPlugins({ capabilities: ['clipboard'] }, { capabilities: ['clipboard'], permissions: [] }), ['App', 'Clipboard'])
})

test('HARMONY_BOOTSTRAP：白名单包含新插件名，插件与事件按名路由', () => {
  for (const name of HARMONY_PLUGIN_NAMES) assert.ok(HARMONY_BOOTSTRAP.includes(`'${name}'`), name)
  for (const event of ['change', 'status', 'position', 'captureChanged', 'notification', 'interrupted']) {
    assert.ok(HARMONY_BOOTSTRAP.includes(`'${event}'`), event)
  }
  assert.ok(HARMONY_BOOTSTRAP.includes('appshell:event'))
})

function fakeWindow(info, origin = info.siteOrigin) {
  const handlers = new Map()
  const w = {
    top: null, self: null,
    location: { origin },
    appshellNative: { getInfo: () => JSON.stringify(info), postMessage: () => {} },
    addEventListener(type, handler) {
      if (!handlers.has(type)) handlers.set(type, [])
      handlers.get(type).push(handler)
    },
    removeEventListener(type, handler) {
      const list = handlers.get(type) ?? []
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    dispatch(type, detail) {
      for (const handler of [...(handlers.get(type) ?? [])]) handler({ type, detail })
    },
  }
  w.top = w.self = w
  return w
}

function install(info, origin = info.siteOrigin) {
  const w = fakeWindow(info, origin)
  new Function('window', HARMONY_BOOTSTRAP)(w)
  return w
}

const BOOT_INFO = {
  protocolVersion: 1, platform: 'harmony', id: 'com.example.shell', name: 'Example', appVersion: '1.2.3',
  build: 7, siteOrigin: 'https://test.example.com', environment: 'test',
  plugins: ['App', 'Permissions', 'WebRecording', ...HARMONY_PLUGIN_NAMES],
}

test('Harmony 桥：新插件暴露 request 方法，事件按 plugin/event 分发', () => {
  const w = install(BOOT_INFO)
  assert.ok(w.appshell)
  assert.equal(w.appshell.platform, 'harmony')
  assert.equal(typeof w.appshell.plugins.AppControl.getInfo, 'function')
  assert.equal(typeof w.appshell.plugins.Clipboard.writeText, 'function')
  assert.equal(typeof w.appshell.plugins.LocalNotifications.schedule, 'function')
  assert.equal(typeof w.appshell.plugins.SecureStorage.get, 'function')
  assert.equal(typeof w.appshell.plugins.Network.getStatus, 'function')
  assert.equal(typeof w.appshell.plugins.AudioPlayer.load, 'function')
  assert.equal(typeof w.appshell.plugins.ImagePicker.pick, 'function')
  assert.equal(typeof w.appshell.plugins.Geolocation.watch, 'function')
  assert.equal(typeof w.appshell.plugins.Screen.setOrientation, 'function')
  assert.equal(typeof w.appshell.plugins.PrivacyScreen.setEnabled, 'function')
  assert.equal(typeof w.appshell.plugins.FileSaver.save, 'function')
  assert.equal(w.appshell.plugins.AppControl.share, undefined, 'Harmony 不注册 share')

  const seen = []
  const audioSeen = []
  const handle = w.appshell.plugins.Network.addListener('change', data => seen.push(data))
  w.appshell.plugins.AudioPlayer.addListener('status', data => audioSeen.push(data))
  w.dispatch('appshell:event', { plugin: 'Network', event: 'change', data: { connected: true, type: 'wifi', metered: false } })
  w.dispatch('appshell:event', { plugin: 'AudioPlayer', event: 'status', data: { state: 'playing' } })
  assert.deepEqual(seen, [{ connected: true, type: 'wifi', metered: false }])
  assert.deepEqual(audioSeen, [{ state: 'playing' }])
  handle.remove()
  w.dispatch('appshell:event', { plugin: 'Network', event: 'change', data: { connected: false } })
  assert.equal(seen.length, 1, 'remove() 后不再收到事件')
  assert.throws(() => w.appshell.plugins.WebRecording.addListener('nope', () => {}), /Unknown WebRecording event/)
})

test('Harmony 桥：不在白名单的插件名与不匹配的 origin 都拒绝安装', () => {
  const unknown = { ...BOOT_INFO, plugins: [...BOOT_INFO.plugins, 'BarcodeScanner'] }
  assert.equal(install(unknown).appshell, undefined)
  const foreign = { ...BOOT_INFO, siteOrigin: 'https://evil.example.com' }
  assert.equal(install(foreign, BOOT_INFO.siteOrigin).appshell, undefined)
})

test('harmony-capabilities：新能力可声明，未实现的明确拒绝，未全局声明仍需要 subset 校验', () => {
  assert.doesNotThrow(() => parseConfig(withHarmony(['clipboard', 'network', 'screen', 'fileSaver']), '/repo'))
  assert.doesNotThrow(() => parseConfig(withHarmony(['localNotifications', 'geolocation', 'imagePicker', 'secureStorage']), '/repo'))
  assert.throws(() => parseConfig(withHarmony(['barcodeScanner']), '/repo'), /Harmony 尚未实现 barcodeScanner/)
  assert.throws(() => parseConfig(withHarmony(['biometrics']), '/repo'), /Harmony 尚未实现 biometrics/)
  assert.throws(() => parseConfig(withHarmony(['haptics']), '/repo'), /Harmony 尚未实现 haptics/)
  const notGlobal = withHarmony(['clipboard'])
  notGlobal.capabilities = notGlobal.capabilities.filter(name => name !== 'clipboard')
  assert.throws(() => parseConfig(notGlobal, '/repo'), /clipboard 未在全局声明/)
  assert.throws(() => parseConfig(withHarmony(['clipboard'], raw => { raw.harmony.capabilities.push('audioPlayer') }), '/repo'),
    /audioPlayer 未在全局声明/)
})

test('Harmony 插件源码：使用本机 SDK 声明的 API 形状', () => {
  const read = name => fs.readFileSync(
    path.join(root, 'templates/harmony/project/entry/src/main/ets/plugins', name), 'utf8')
  const clipboard = read('ClipboardPlugin.ets')
  assert.match(clipboard, /createData\(pasteboard\.MIMETYPE_PIXELMAP, pixelMap\)/)
  assert.ok(!clipboard.includes('createPixelMapData'))
  const audio = read('AudioPlayerPlugin.ets')
  assert.ok(audio.includes('createMediaSourceWithUrl'))
  assert.ok(!audio.includes('createAVSourceWithUrl'))
  assert.ok(audio.includes('new OkResult()'))
  const imagePicker = read('ImagePickerPlugin.ets')
  assert.ok(imagePicker.includes('camera.CameraPosition.CAMERA_POSITION_BACK'))
  assert.ok(!imagePicker.includes('cameraPicker.CameraPosition'))
  const network = read('NetworkPlugin.ets')
  assert.ok(network.includes('createNetConnection'))
  assert.ok(network.includes('.register('))
  assert.ok(network.includes('.unregister('))
  assert.ok(network.includes('networkCap'))
  assert.ok(!network.includes('NetCapabilitiesChangeInfo'))
  assert.ok(!network.includes('networkCapabilities'))
  const bridge = fs.readFileSync(path.join(root, 'templates/harmony/project/entry/src/main/ets/web/HarmonyBridge.ets'), 'utf8')
  assert.match(bridge, /autoplay: boolean = false;/)
  assert.match(bridge, /loop: boolean = false;/)
  assert.ok(bridge.includes("present.includes('autoplay')"))
  assert.ok(bridge.includes("present.includes('headers')"))
})

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-harmony-plugins-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, '.gitignore'), '/.appshell/\n/dist/\n')
  // 公开版 Demo 的 web.version 取自 package.json；夹具提供同版本号的清单。
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.42' }))
  fs.writeFileSync(path.join(dir, 'build-web.mjs'), [
    "import fs from 'node:fs'",
    "fs.rmSync('dist', { recursive: true, force: true })",
    "fs.mkdirSync('dist', { recursive: true })",
    "fs.writeFileSync('dist/index.html', '<html>harmony plugins</html>')",
  ].join('\n'))
  fs.mkdirSync(path.join(dir, 'appshell/harmony-res'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'appshell/harmony-res/app_icon.png'), PNG)
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']]) {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  return dir
}

test('prebuild harmony：info.plugins、能力开关与模块权限都按所选能力生成', async t => {
  process.env.APPSHELL_WEB_VERSION = '1.0.42'
  t.after(() => { delete process.env.APPSHELL_WEB_VERSION })
  const dir = fixture(t)
  const raw = withHarmony(['clipboard', 'localNotifications', 'network', 'imagePicker', 'geolocation', 'screen'])
  raw.capabilities.push('fileSaver') // 全局声明但 harmony 未选择：不编入
  const config = parseConfig(raw, dir)
  const built = await prebuildHarmony(config, environment(config, 'test'), { allowDirty: false })
  const output = path.join(dir, '.appshell/harmony')
  assert.equal(built.dir, output)

  const bundle = fs.readFileSync(path.join(output, 'entry/src/main/ets/generated/WebBundle.ets'), 'utf8')
  const info = JSON.parse(JSON.parse(bundle.match(/APP_INFO: string = (".*");/)[1]))
  assert.deepEqual(info.plugins, ['App', 'Permissions', 'WebRecording', 'Clipboard', 'LocalNotifications', 'Network',
    'ImagePicker', 'Geolocation', 'Screen'])
  for (const [constant, expected] of [
    ['CLIPBOARD_ENABLED', true], ['LOCAL_NOTIFICATIONS_ENABLED', true], ['SECURE_STORAGE_ENABLED', false],
    ['NETWORK_ENABLED', true], ['AUDIO_PLAYER_ENABLED', false], ['IMAGE_PICKER_ENABLED', true],
    ['GEOLOCATION_ENABLED', true], ['SCREEN_ENABLED', true], ['PRIVACY_SCREEN_ENABLED', false],
    ['FILE_SAVER_ENABLED', false],
  ]) {
    assert.match(bundle, new RegExp(`export const ${constant}: boolean = ${expected};`), constant)
  }

  const module = JSON.parse(fs.readFileSync(path.join(output, 'entry/src/main/module.json5'), 'utf8')).module
  const permissions = module.requestPermissions.map(entry => entry.name)
  for (const name of ['ohos.permission.GET_NETWORK_INFO', 'ohos.permission.PUBLISH_AGENT_REMINDER',
    'ohos.permission.APPROXIMATELY_LOCATION', 'ohos.permission.LOCATION', 'ohos.permission.CAMERA']) {
    assert.ok(permissions.includes(name), name)
  }
  assert.ok(permissions.includes('ohos.permission.KEEP_BACKGROUND_RUNNING'), 'recording 仍保留后台任务')
  const strings = JSON.parse(fs.readFileSync(path.join(output, 'entry/src/main/resources/base/element/string.json'), 'utf8')).string
  assert.ok(strings.some(entry => entry.name === 'location_reason'))
  assert.ok(strings.some(entry => entry.name === 'camera_reason'))

  for (const file of ['ClipboardPlugin.ets', 'LocalNotificationsPlugin.ets', 'SecureStoragePlugin.ets', 'NetworkPlugin.ets',
    'AudioPlayerPlugin.ets', 'ImagePickerPlugin.ets', 'GeolocationPlugin.ets', 'ScreenPlugin.ets',
    'PrivacyScreenPlugin.ets', 'FileSaverPlugin.ets', 'Shared.ets', 'AppControlPlugin.ets']) {
    assert.ok(fs.existsSync(path.join(output, 'entry/src/main/ets/plugins', file)), file)
  }
  const bridge = fs.readFileSync(path.join(output, 'entry/src/main/ets/web/HarmonyBridge.ets'), 'utf8')
  for (const capability of ['CLIPBOARD_ENABLED', 'LOCAL_NOTIFICATIONS_ENABLED', 'SECURE_STORAGE_ENABLED', 'NETWORK_ENABLED',
    'AUDIO_PLAYER_ENABLED', 'IMAGE_PICKER_ENABLED', 'GEOLOCATION_ENABLED', 'SCREEN_ENABLED',
    'PRIVACY_SCREEN_ENABLED', 'FILE_SAVER_ENABLED']) {
    assert.ok(bridge.includes(capability), capability)
  }
  assert.ok(!bridge.includes("plugin === 'BarcodeScanner'"))
})
