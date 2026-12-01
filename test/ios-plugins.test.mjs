import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import { iosLayout, appShellPluginsSwift, appShellConfigSwift, iosBackgroundModes } from '../src/ios.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const config = parseConfig(JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8')), '/repo')
const env = environment(config, 'test')

// 能力 → 源码文件 → 插件类（jsName 为类名去掉 Plugin 后缀）
const PLUGINS = [
  ['clipboard', 'ClipboardPlugin.swift', 'Clipboard'],
  ['localNotifications', 'LocalNotificationsPlugin.swift', 'LocalNotifications'],
  ['secureStorage', 'SecureStoragePlugin.swift', 'SecureStorage'],
  ['network', 'NetworkPlugin.swift', 'Network'],
  ['barcodeScanner', 'BarcodeScannerPlugin.swift', 'BarcodeScanner'],
  ['biometrics', 'BiometricsPlugin.swift', 'Biometrics'],
  ['audioPlayer', 'AudioPlayerPlugin.swift', 'AudioPlayer'],
  ['imagePicker', 'ImagePickerPlugin.swift', 'ImagePicker'],
  ['geolocation', 'GeolocationPlugin.swift', 'Geolocation'],
  ['screen', 'ScreenPlugin.swift', 'Screen'],
  ['haptics', 'HapticsPlugin.swift', 'Haptics'],
  ['privacyScreen', 'PrivacyScreenPlugin.swift', 'PrivacyScreen'],
  ['fileSaver', 'FileSaverPlugin.swift', 'FileSaver'],
]

test('iOS 通用能力组：源码进工程并按能力注册插件', () => {
  const capabilities = PLUGINS.map(([capability]) => capability)
  const layout = iosLayout(capabilities)
  const swift = appShellPluginsSwift(capabilities)
  for (const [capability, file, jsName] of PLUGINS) {
    const source = path.join(root, 'templates/ios/swift', capability, file)
    assert.ok(fs.existsSync(source), `${capability} 缺少 ${file}`)
    assert.ok(layout.sources.includes(file), `${file} 没有进 iosLayout.sources`)
    assert.match(swift, new RegExp(`registerPluginInstance\\(${jsName}Plugin\\(\\)\\)`), `${jsName}Plugin 没有注册`)
    const body = fs.readFileSync(source, 'utf8')
    assert.match(body, new RegExp(`final class ${jsName}Plugin: CAPPlugin, CAPBridgedPlugin`), `${file} 不是 bridged 插件`)
    assert.match(body, new RegExp(`let jsName = "${jsName}"`), `${file} jsName 不一致`)
  }
  // 没启用的能力不注册
  assert.doesNotMatch(appShellPluginsSwift([]), /ClipboardPlugin|FileSaverPlugin/)
  // 只启用其中一项时只注册这一项
  const one = appShellPluginsSwift(['haptics'])
  assert.match(one, /registerPluginInstance\(HapticsPlugin\(\)\)/)
  assert.doesNotMatch(one, /ClipboardPlugin/)
  // 本地通知：冷启动代理随源码入工程，并在启动钩子里接住点击
  assert.ok(layout.sources.includes('LocalNotificationCenter.swift'))
  assert.match(appShellPluginsSwift(['localNotifications']), /LocalNotificationCenter\.shared\.start\(\)/)
})

test('iOS 通用能力组：方法名与契约一致', () => {
  const expected = {
    ClipboardPlugin: ['writeText', 'readText', 'writeImage', 'readImage'],
    LocalNotificationsPlugin: ['request', 'schedule', 'cancel', 'cancelAll', 'list'],
    SecureStoragePlugin: ['get', 'set', 'remove', 'clear'],
    NetworkPlugin: ['getStatus'],
    BarcodeScannerPlugin: ['scan'],
    BiometricsPlugin: ['available', 'authenticate'],
    AudioPlayerPlugin: ['load', 'play', 'pause', 'seek', 'stop', 'setVolume', 'getStatus'],
    ImagePickerPlugin: ['pick'],
    GeolocationPlugin: ['getCurrent', 'watch', 'clearWatch'],
    ScreenPlugin: ['setKeepAwake', 'setOrientation', 'setFullscreen'],
    HapticsPlugin: ['impact', 'notification', 'vibrate'],
    PrivacyScreenPlugin: ['setEnabled'],
    FileSaverPlugin: ['save'],
  }
  for (const [capability, , jsName] of PLUGINS) {
    const body = fs.readFileSync(path.join(root, 'templates/ios/swift', capability, `${jsName}Plugin.swift`), 'utf8')
    for (const method of expected[`${jsName}Plugin`]) {
      assert.match(body, new RegExp(`CAPPluginMethod\\(name: "${method}"`), `${jsName}Plugin 缺少 ${method}`)
    }
  }
})

test('audioPlayer 给 Info.plist 后台模式加 audio', () => {
  assert.ok(iosBackgroundModes({ ...config, capabilities: ['audioPlayer'] }).includes('audio'))
  assert.ok(!iosBackgroundModes({ ...config, capabilities: [] }).includes('audio'))
  // 现有能力组的行为不变
  const callModes = iosBackgroundModes({ ...config, capabilities: ['backgroundCall'] })
  assert.ok(callModes.includes('audio'))
  assert.ok(iosBackgroundModes({ ...config, capabilities: ['push'] }).includes('remote-notification'))
  // prebuildIos 生成的 appshell.json（configure.rb 写进 Info.plist）用同一函数
  const source = fs.readFileSync(path.join(root, 'src/ios.mjs'), 'utf8')
  assert.match(source, /backgroundModes: iosBackgroundModes\(config\)/)
})

test('AppShellConfig 生成 iOS 版本常量', () => {
  const swift = appShellConfigSwift(config, env)
  assert.ok(swift.includes(`static let appVersion = ${JSON.stringify(config.ios.version)}`))
  assert.ok(swift.includes(`static let appBuild = ${config.ios.buildNumber}`))
})

test('AppControl 新增 getInfo / share，保留 takePendingLinks 形状', () => {
  const body = fs.readFileSync(path.join(root, 'templates/ios/swift/core/AppControlPlugin.swift'), 'utf8')
  assert.match(body, /CAPPluginMethod\(name: "getInfo"/)
  assert.match(body, /CAPPluginMethod\(name: "share"/)
  assert.match(body, /CAPPluginMethod\(name: "openUrl"/)
  assert.match(body, /CAPPluginMethod\(name: "takePendingLinks"/)
  assert.match(body, /"appVersion": AppShellConfig\.appVersion/)
  assert.match(body, /"build": AppShellConfig\.appBuild/)
  assert.match(body, /"links": AppShellLinks\.shared\.takePage\(\)\.map/)
  // openUrl：白名单含 http/https/tel/mailto，非法 URL 统一 INVALID_ARGUMENT
  assert.match(body, /allowedSchemes: Set<String> = \["http", "https", "tel", "mailto"\]/)
  assert.match(body, /"url must be an http\(s\), tel or mailto URL", "INVALID_ARGUMENT"/)
  assert.doesNotMatch(body, /INVALID_URL/)
})

test('iOS 本地化：空列表直接传 null，configure.rb 兼容 JSON null', () => {
  const source = fs.readFileSync(path.join(root, 'src/ios.mjs'), 'utf8')
  assert.match(source, /localizations: shellLocalizations,/)
  assert.doesNotMatch(source, /shellLocalizations\.length/)
  const ruby = fs.readFileSync(path.join(root, 'templates/ios/configure.rb'), 'utf8')
  assert.match(ruby, /localizations = Array\(ios\['localizations'\]\)/)
  // 业务扩展 infoPlist 的数组合并仍然保留
  assert.match(ruby, /plist\[key\]\.is_a\?\(Array\) && value\.is_a\?\(Array\)/)
})

test('条码预览层不使用 UIView.AutoresizingMask，布局时同步 bounds', () => {
  const body = fs.readFileSync(path.join(root, 'templates/ios/swift/barcodeScanner/BarcodeScannerPlugin.swift'), 'utf8')
  assert.doesNotMatch(body, /autoresizingMask/)
  assert.match(body, /override func viewDidLayoutSubviews\(\)/)
  assert.ok(body.includes('preview?.frame = self.view.bounds'))
})

test('SecureStorage.get 的读取查询显式要求返回数据，只有 get 带这两个标志', () => {
  const body = fs.readFileSync(path.join(root, 'templates/ios/swift/secureStorage/SecureStoragePlugin.swift'), 'utf8')
  const getStart = body.indexOf('@objc func get(')
  const setStart = body.indexOf('@objc func set(')
  assert.ok(getStart >= 0 && setStart > getStart, '找不到 get / set 方法')
  const getBody = body.slice(getStart, setStart)
  assert.match(getBody, /query\[kSecReturnData as String\] = true/)
  assert.match(getBody, /query\[kSecMatchLimit as String\] = kSecMatchLimitOne/)
  // kSecReturnData 只在 get 出现；kSecMatchLimit 出现在标志名与 kSecMatchLimitOne 两处
  assert.equal(body.split('kSecReturnData').length - 1, 1)
  assert.equal(body.split('kSecMatchLimit').length - 1, 2)
  const base = body.slice(body.indexOf('private func baseQuery'), body.indexOf('private func validKey'))
  assert.doesNotMatch(base, /kSecReturnData|kSecMatchLimit/)
})

test('iOS 平台限制：Screen 全屏 reject UNSUPPORTED，FileSaver 取消 reject CANCELLED', () => {
  const screen = fs.readFileSync(path.join(root, 'templates/ios/swift/screen/ScreenPlugin.swift'), 'utf8')
  assert.match(screen, /setFullscreen[\s\S]*reject\("fullscreen is not supported on iOS", "UNSUPPORTED"\)/)
  const saver = fs.readFileSync(path.join(root, 'templates/ios/swift/fileSaver/FileSaverPlugin.swift'), 'utf8')
  assert.match(saver, /reject\("save cancelled", "CANCELLED"\)/)
})
