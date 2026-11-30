// screenCapture、个推、Android 业务扩展：配置校验与生成物。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import {
  appShellConfigJava, appShellPluginsJava, assembleManifest, capabilityTemplates, pushGradle, gradleRepositories,
  shellJson, resourcesXml, prepareExtensionModule, EXTENSION_MODULE, JITPACK_REPOSITORY, GETUI_REPOSITORY,
} from '../src/android.mjs'
import { iosLayout, appShellPluginsSwift, appShellScreenConfigSwift, broadcastIdentity } from '../src/ios.mjs'
import { builderConfig, RELEASE_FUSES } from '../src/desktop.mjs'

const require = createRequire(import.meta.url)
const { normalizeListOptions, normalizeSnapshot, SOURCE_ID } = require('../templates/desktop/lib/screen.js')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const example = () => JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))

const GETUI = {
  provider: 'getui', appId: 'AbCdEf0123456789XyZ01',
  channels: { xiaomi: { appId: '2882303761500000000', appKey: '5500000000000' }, oppo: { appKey: 'abc', appSecret: 'def' } },
  notificationChannel: { id: 'example_messages', name: '消息通知' },
  tap: { scheme: 'examplepush', host: 'com.example.push', path: '/notification' },
}

/** 在 Demo 示例上启用能力组合：个推 + 屏幕共享 + 业务扩展。 */
function capabilityConfig(mutate = () => {}) {
  const raw = example()
  raw.capabilities = ['push', 'screenCapture', 'windows', 'system']
  raw.permissions = ['microphone', 'camera', 'notifications']
  raw.wechat = null
  raw.push = { android: structuredClone(GETUI), ios: { provider: 'apns', environment: 'development' } }
  raw.screenCapture = { allowedHosts: ['cast.example.com'], broadcastName: '屏幕共享' }
  raw.strings = {
    backAgainToDesktop: '再按一次回到桌面', screenCaptureNotificationChannel: '屏幕共享',
    screenCaptureNotificationTitle: '正在共享屏幕', screenCaptureNotificationText: '屏幕画面正在发送', screenCaptureStop: '停止共享',
  }
  raw.android.hotUpdate = null
  raw.ios.hotUpdate = null
  raw.desktop.hotUpdate = null
  raw.desktop.recordingDirectory = null
  raw.ios.backgroundRecording = false
  raw.ios.usageDescriptions = { NSMicrophoneUsageDescription: 'm', NSCameraUsageDescription: 'c' }
  raw.android.extension = {
    dir: 'android/extension', plugins: ['com.example.app.PencilPlugin'], dependencies: ['androidx.annotation:annotation:1.9.1'],
    repositories: ['https://maven.example.com/releases'], manifestPlaceholders: { EXAMPLE_FLAVOR: 'pre' },
  }
  mutate(raw)
  return parseConfig(raw, '/repo')
}

test('能力组合（个推 + 屏幕共享 + 业务扩展）通过校验', () => {
  const config = capabilityConfig()
  assert.equal(config.push.android.provider, 'getui')
  assert.deepEqual(config.screenCapture.allowedHosts, ['cast.example.com'])
})

test('screenCapture：白名单必填、只能是域名；没开能力时必须写 null；通知文案必填', () => {
  assert.throws(() => capabilityConfig(raw => { raw.screenCapture.allowedHosts = [] }), /screenCapture\.allowedHosts: 至少一个域名/)
  for (const bad of ['https://cast.example.com', '*.cast.example.com', 'cast.example.com:443', 'localhost']) {
    assert.throws(() => capabilityConfig(raw => { raw.screenCapture.allowedHosts = [bad] }), /allowedHosts\[0\]/, bad)
  }
  assert.throws(() => capabilityConfig(raw => {
    raw.capabilities = ['push', 'windows']
    raw.strings = { backAgainToDesktop: raw.strings.backAgainToDesktop }
  }), /screenCapture: 未启用 screenCapture 能力时必须写 null/)
  assert.throws(() => capabilityConfig(raw => { raw.capabilities = ['push', 'windows'] }), /strings\.screenCaptureNotificationChannel: 未知字段/)
  assert.throws(() => capabilityConfig(raw => { delete raw.strings.screenCaptureStop }), /strings\.screenCaptureStop: 缺失/)
  assert.throws(() => capabilityConfig(raw => { raw.screenCapture.broadcastName = 'a<b' }), /broadcastName/)
})

test('个推：字段按 provider 校验，厂商通道只收个推支持的', () => {
  assert.throws(() => capabilityConfig(raw => { raw.push.android.provider = 'fcm' }), /只支持 jpush \/ getui/)
  assert.throws(() => capabilityConfig(raw => { raw.push.android.appKey = 'x' }), /push\.android\.appKey: 未知字段/)
  assert.throws(() => capabilityConfig(raw => { raw.push.android.channels.meizu = { appId: '1', appKey: '2' } }), /个推不支持这个厂商通道/)
  assert.throws(() => capabilityConfig(raw => { raw.push.android.channels.oppo = { appId: '1', appKey: '2', appSecret: '3' } }), /oppo\.appId: 未知字段/)
  assert.throws(() => capabilityConfig(raw => { raw.push.android.tap.path = 'notification' }), /tap\.path/)
  assert.throws(() => capabilityConfig(raw => { delete raw.push.android.notificationChannel }), /notificationChannel: 缺失/)
})

test('Android 业务扩展：插件写完整类名、依赖不允许动态版本、仓库只收 https', () => {
  assert.throws(() => capabilityConfig(raw => { raw.android.extension.plugins = ['PencilPlugin'] }), /完整类名/)
  for (const bad of ['androidx.annotation:annotation:+', 'androidx.annotation:annotation:latest.release', 'androidx.annotation:annotation']) {
    assert.throws(() => capabilityConfig(raw => { raw.android.extension.dependencies = [bad] }), /dependencies\[0\]/, bad)
  }
  assert.throws(() => capabilityConfig(raw => { raw.android.extension.repositories = ['http://maven.example.com'] }), /https/)
  assert.throws(() => capabilityConfig(raw => { raw.android.extension.dir = '../outside' }), /仓库内的相对路径/)
  assert.throws(() => capabilityConfig(raw => { raw.android.extension.manifestPlaceholders = { 'bad-key': 'x' } }), /manifestPlaceholders 键/)
  assert.doesNotThrow(() => capabilityConfig(raw => { raw.android.extension = null }))
})

test('Android：个推选 push-getui 模板，占位符补齐所有厂商、依赖带排除项', () => {
  const config = capabilityConfig()
  assert.deepEqual(capabilityTemplates(config), ['push-getui', 'screenCapture'])
  const push = pushGradle(config)
  assert.equal(push.placeholders.GETUI_APPID, GETUI.appId)
  assert.equal(push.placeholders.XIAOMI_APP_ID, GETUI.channels.xiaomi.appId)
  assert.equal(push.placeholders.HUAWEI_APP_ID, '') // 没配的厂商为空串：插件 Manifest 仍会引用
  assert.equal(push.placeholders.APPSHELL_PUSH_TAP_SCHEME, 'examplepush')
  const oppo = push.dependencies.find(dep => dep.notation.startsWith('com.assist-v3:oppo'))
  assert.deepEqual(oppo.excludes, ['com.google.code.gson', 'commons-codec', 'com.android.support'])
  assert.ok(push.dependencies.every(dep => typeof dep.notation === 'string' && Array.isArray(dep.excludes)))
  assert.ok(!push.dependencies.some(dep => dep.notation.includes('hwp')), '没配华为就不引华为插件')
})

test('Android：仓库去重汇总；Kotlin 只在需要时开；扩展信息写进 appshell.json', () => {
  const config = capabilityConfig()
  assert.deepEqual(gradleRepositories(config), [GETUI_REPOSITORY, JITPACK_REPOSITORY, 'https://maven.example.com/releases'])
  const env = environment(config, 'test')
  const shell = shellJson(config, env, null)
  assert.equal(shell.kotlin, true)
  assert.deepEqual(shell.extension, { module: EXTENSION_MODULE, dependencies: ['androidx.annotation:annotation:1.9.1'], manifestPlaceholders: { EXAMPLE_FLAVOR: 'pre' } })
  const demo = parseConfig(example(), '/repo')
  assert.equal(shellJson(demo, environment(demo, 'test'), null).kotlin, false)
  assert.equal(shellJson(demo, environment(demo, 'test'), null).extension, null)
})

test('Android：生成代码登记屏幕共享与扩展插件、写入白名单与通知渠道', () => {
  const config = capabilityConfig()
  const plugins = appShellPluginsJava(config.capabilities, config.android.extension.plugins)
  assert.match(plugins, /registerPlugin\(ScreenCapturePlugin\.class\)/)
  assert.match(plugins, /registerPlugin\(com\.example\.app\.PencilPlugin\.class\)/)
  assert.match(plugins, /PushPlugin\.initIfConsented/)
  const java = appShellConfigJava(config, environment(config, 'test'))
  assert.match(java, /SCREEN_CAPTURE_ALLOWED_HOSTS = \{ "cast\.example\.com" \}/)
  assert.match(java, /PUSH_CHANNEL_ID = "example_messages"/)
  assert.match(resourcesXml(config).strings, /<string name="screen_capture_stop">停止共享<\/string>/)
})

test('Android Manifest：个推入口与屏幕共享服务；不套极光的权限剔除', () => {
  const config = capabilityConfig()
  const template = fs.readFileSync(path.join(root, 'templates/android/project/app/src/main/AndroidManifest.xml'), 'utf8')
  const manifest = assembleManifest(template, capabilityTemplates(config), config.permissions, [], 'getui')
  assert.match(manifest, /\.PushTapActivity/)
  assert.match(manifest, /\$\{APPSHELL_PUSH_TAP_SCHEME\}/)
  assert.match(manifest, /<action android:name="com\.getui\.sdk\.action" \/>/)
  assert.match(manifest, /foregroundServiceType="mediaProjection"/)
  assert.match(manifest, /FOREGROUND_SERVICE_MEDIA_PROJECTION/)
  assert.doesNotMatch(manifest, /cn\.jpush|tools:node="remove"/)
  assert.match(manifest, /android:usesCleartextTraffic="false"\s+tools:replace="android:usesCleartextTraffic"/)
  assert.match(manifest, /xmlns:tools="http:\/\/schemas\.android\.com\/tools"/)
  // 每个能力组片段都是 XML：<queries> 必须自带外层元素
  assert.equal((manifest.match(/<queries>/g) ?? []).length, (manifest.match(/<\/queries>/g) ?? []).length)
})

test('Android 扩展模块：只收 src/，生成 build.gradle 并 include 进工程', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-ext-'))
  const android = path.join(repo, '.appshell', 'android', 'android')
  fs.mkdirSync(android, { recursive: true })
  fs.writeFileSync(path.join(android, 'settings.gradle'), "include ':app'\n")
  const dir = path.join(repo, 'android', 'extension')
  fs.mkdirSync(path.join(dir, 'src', 'main', 'java'), { recursive: true })
  const config = { root: repo, android: { extension: { dir: 'android/extension' } } }
  prepareExtensionModule(config, android)
  assert.match(fs.readFileSync(path.join(android, 'settings.gradle'), 'utf8'), /include ':appshell-extension'/)
  assert.match(fs.readFileSync(path.join(android, EXTENSION_MODULE, 'build.gradle'), 'utf8'), /com\.android\.library/)
  assert.ok(fs.existsSync(path.join(android, EXTENSION_MODULE, 'src', 'main', 'AndroidManifest.xml')), '没有 Manifest 时补一个空的')
  fs.writeFileSync(path.join(dir, 'build.gradle'), '')
  assert.throws(() => prepareExtensionModule(config, android), /只能包含 src\//)
  fs.rmSync(repo, { recursive: true, force: true })
})

test('iOS：屏幕共享编入插件与共用源码，广播扩展标识由 Bundle ID 推出', () => {
  const config = capabilityConfig()
  const layout = iosLayout(config.capabilities, config.permissions)
  for (const name of ['ScreenCapturePlugin.swift', 'ScreenLease.swift', 'ScreenReplay.swift', 'AppShellScreenConfig.swift']) {
    assert.ok(layout.sources.includes(name), name)
  }
  assert.match(appShellPluginsSwift(config.capabilities), /registerPluginInstance\(ScreenCapturePlugin\(\)\)/)
  assert.deepEqual(broadcastIdentity(config), { bundleId: `${config.ios.bundleId}.broadcast`, appGroup: `group.${config.ios.bundleId}` })
  const swift = appShellScreenConfigSwift(config)
  assert.match(swift, /allowedHosts: \[String\] = \["cast\.example\.com"\]/)
  assert.match(swift, /appGroup = "group\./)
  // 模板不能写死测试用应用的域名、App Group 或扩展 ID
  for (const dir of ['templates/ios/swift/screenCapture', 'templates/ios/broadcast', 'templates/android/capabilities/screenCapture/main']) {
    for (const file of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      const full = path.join(root, dir, file)
      if (fs.statSync(full).isFile()) assert.doesNotMatch(fs.readFileSync(full, 'utf8'), /cast\.example\.com|group\.com\.example|com\.example\.demo\.preview\.broadcast/i, full)
    }
  }
})

test('桌面 ScreenCapture：参数校验', () => {
  assert.deepEqual(normalizeListOptions({}), { types: ['screen', 'window'], thumbnailWidth: 320, icons: true, includeOwnWindows: false })
  assert.deepEqual(normalizeListOptions({ types: ['screen', 'screen'], thumbnailWidth: 0, icons: false, includeOwnWindows: true }), { types: ['screen'], thumbnailWidth: 0, icons: false, includeOwnWindows: true })
  assert.throws(() => normalizeListOptions({ types: ['tab'] }), /types/)
  assert.throws(() => normalizeListOptions({ thumbnailWidth: 5000 }), /0~1920/)
  assert.deepEqual(normalizeSnapshot({ sourceId: 'screen:1:0' }), { sourceId: 'screen:1:0', maxWidth: 1920, quality: 85 })
  for (const bad of ['', 'screen:1', 'window:a:0', '../x', 'screen:1:0;rm']) assert.equal(SOURCE_ID.test(bad), false, bad)
  assert.throws(() => normalizeSnapshot({ sourceId: 'web-contents-media-stream://1' }), /sourceId/)
})

test('桌面正式包关掉调试熔丝；不经 electron-builder 的 electronFuses（ad-hoc 补签名的路径截断会踩中 .appshell）', () => {
  assert.equal(RELEASE_FUSES.runAsNode, false)
  assert.equal(RELEASE_FUSES.enableNodeCliInspectArguments, false)
  assert.equal(RELEASE_FUSES.enableNodeOptionsEnvironmentVariable, false)
  const config = parseConfig(example(), '/repo')
  assert.equal(builderConfig(config, { debug: false, targets: { mac: ['dmg'], win: ['nsis'] } }).electronFuses, undefined)
  const hook = fs.readFileSync(path.join(root, 'templates/desktop/build/after-pack.cjs'), 'utf8')
  // 熔丝必须在补 ad-hoc 签名之前翻转，否则签名失效、Apple Silicon 上起不来
  assert.ok(hook.indexOf('addElectronFuses') < hook.indexOf("'--sign', '-'"))
})

test('iOS：开了录音能力组最低 17.0（AVAudioApplication）；没开可以到 15.0', () => {
  assert.doesNotThrow(() => capabilityConfig(raw => { raw.ios.deploymentTarget = '15.0' }))
  const demo = example(); demo.ios.deploymentTarget = '16.4'
  assert.throws(() => parseConfig(demo, '/repo'), /ios\.deploymentTarget: 启用 recording 能力时最低 17\.0/)
})

test('后台能力：Android 只编入 backgroundCall，iOS 编入通用 camera / pencil 模板', async () => {
  const config = capabilityConfig(raw => {
    raw.capabilities = ['backgroundCall', 'backgroundCamera', 'pencilDrawing']
    raw.permissions = ['camera', 'notifications']
    raw.push = null
    raw.screenCapture = null
    raw.ios.usageDescriptions = { NSCameraUsageDescription: 'c' }
    raw.android.extension = null
    raw.desktop.tray = null
    raw.desktop.hotUpdate = null
    raw.desktop.recordingDirectory = null
    raw.android.hotUpdate = null
    raw.ios.hotUpdate = null
    raw.strings = { backAgainToDesktop: '返回桌面' }
    raw.ios.keyboardScrollLock = true
    raw.ios.localizations = ['en', 'zh-Hans']
  })
  const { androidVersionCode } = await import('../src/android.mjs')
  assert.equal(androidVersionCode(config), config.android.versionCode)
  assert.match(appShellPluginsJava(config.capabilities), /BackgroundCallPlugin\.class/)
  assert.doesNotMatch(appShellPluginsJava(config.capabilities), /BackgroundCameraPlugin/)
  const { capabilityTemplates } = await import('../src/android.mjs')
  assert.deepEqual(capabilityTemplates(config), ['backgroundCall'])
  const { iosLayout } = await import('../src/ios.mjs')
  const layout = iosLayout(config.capabilities, config.permissions)
  for (const name of ['BackgroundCallPlugin.swift', 'BackgroundCallCompanion.swift', 'BackgroundCamera.swift', 'BackgroundCameraPlugin.swift',
    'PencilDrawingInteraction.swift', 'WebViewKeyboardScroll.swift', 'WebViewViewportRecovery.swift']) assert.ok(layout.sources.includes(name), name)
  for (const dir of ['backgroundCall', 'backgroundCamera', 'pencilDrawing', 'core']) {
    for (const file of fs.readdirSync(path.join(root, 'templates/ios/swift', dir), { recursive: true })) {
      const full = path.join(root, 'templates/ios/swift', dir, file)
      if (fs.statSync(full).isFile()) assert.doesNotMatch(fs.readFileSync(full, 'utf8'), /minutex|edumind|demoapp|classroom|__EDU/i, full)
    }
  }
})

test('桌面：开了 screenCapture 才放行 display-capture 权限（否则选好来源也会被拒）', () => {
  const main = fs.readFileSync(path.join(root, 'templates/desktop/main.js'), 'utf8')
  assert.match(main, /if \(shellConfig\.capabilities\.includes\('screenCapture'\)\) allowed\.add\('display-capture'\)/)
  assert.doesNotMatch(main.match(/const allowed = new Set\(\[[^\]]*\]\)/)[0], /display-capture/, '默认集合里不能有 display-capture')
})
