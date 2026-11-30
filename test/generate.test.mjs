import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import { appShellConfigJava, appShellPluginsJava, assembleManifest, resourcesXml, checkResources, pushGradle } from '../src/android.mjs'
import { iosLayout, iosCapabilities, iosLinking, appShellPluginsSwift, appShellConfigSwift, appShellPermissionsSwift, readWebLocalizations, mergeIosLocalizations } from '../src/ios.mjs'
import { digestDirectory, MANIFEST_FILE } from '../src/web.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const config = parseConfig(JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8')), '/repo')
const env = environment(config, 'test')

test('Android 生成的配置类带上根页和快捷方式', () => {
  const java = appShellConfigJava(config, env)
  assert.match(java, /APPLICATION_ID = "com\.example\.demo"/)
  assert.match(java, /new RootPage\("\/profile", new String\[\] \{ "tab=thoughts"/)
  assert.match(java, /android\.R\.drawable\.ic_btn_speak_now, "\/"\)/)
})

test('只登记启用的能力组插件', () => {
  assert.doesNotMatch(appShellPluginsJava(['recording']), /Wechat|WebBundleUpdater/)
  assert.match(appShellPluginsJava(['recording']), /registerPlugin\(NativeRecorderPlugin\.class\)/)
  assert.doesNotMatch(appShellPluginsJava(['wechat']), /NativeRecorder/)
  assert.match(appShellPluginsJava(['hotUpdate']), /EmbeddedWebBundleState\.resetAfterApkUpdate/)
})

test('Manifest 片段按能力组拼装，未启用的不出现', () => {
  const template = fs.readFileSync(path.join(root, 'templates/android/project/app/src/main/AndroidManifest.xml'), 'utf8')
  const full = assembleManifest(template, ['recording', 'wechat'])
  assert.match(full, /RECORD_AUDIO/)
  assert.match(full, /\$\{applicationId\}\.wxapi\.WXEntryActivity/)
  assert.doesNotMatch(full, /<!-- appshell:[a-z]+ -->/)
  const bare = assembleManifest(template, [])
  assert.doesNotMatch(bare, /RECORD_AUDIO|com\.tencent\.mm/)
  const declared = assembleManifest(template, ['recording'], ['microphone', 'camera', 'location'])
  assert.equal(declared.match(/permission\.RECORD_AUDIO"/g).length, 1)
  assert.match(declared, /permission\.CAMERA"/)
  assert.match(declared, /ACCESS_FINE_LOCATION/)
  assert.doesNotMatch(assembleManifest(template, [], ['microphone']), /CAMERA/)
})

test('字符串资源按 XML 转义', () => {
  const xml = resourcesXml({ ...config, app: { ...config.app, name: "A's" } }).strings
  assert.match(xml, /<string name="app_name">A\\'s<\/string>/)
  assert.match(xml, /wechat_app_id/)
})

test('Demo 示例资源齐全；缺图标在 prebuild 阶段报错', () => {
  assert.doesNotThrow(() => checkResources(path.join(root, 'examples/demo/appshell/android-res'), config.capabilities))
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-res-'))
  fs.mkdirSync(path.join(empty, 'mipmap-hdpi'))
  assert.throws(() => checkResources(empty, []), /ic_launcher, ic_launcher_round, appshell_splash_mark/)
})

test('iOS 只编入已实现的能力组', () => {
  const layout = iosLayout(config.capabilities)
  assert.ok(layout.sources.includes('ShellMicrophonePlugin.swift'))
  for (const name of ['NativeRecorderPlugin.swift', 'RecorderSession.swift', 'NativeRecorderRecovery.swift']) {
    assert.ok(layout.sources.includes(name))
    assert.ok(!iosLayout(['wechat']).sources.includes(name))
  }
  assert.ok(!iosLayout(['wechat']).sources.includes('NativeRecorderPlugin.swift'))
  const withPerms = iosLayout(['recording'], ['microphone', 'camera'])
  assert.ok(withPerms.sources.includes('CameraPermission.swift'))
  assert.ok(!withPerms.sources.includes('LocationPermission.swift'))
  assert.match(appShellPermissionsSwift(['microphone', 'location']), /\[MicrophonePermission\(\), LocationPermission\(\)\]/)
  assert.deepEqual(iosCapabilities(config).skipped, [])
  // 热更新：源码进工程、插件登记、容器创建前取服务目录；没开时钩子回 nil、配置常量为空
  assert.ok(layout.sources.includes('WebBundleUpdaterPlugin.swift') && layout.sources.includes('ShellZip.swift'))
  assert.match(appShellPluginsSwift(['hotUpdate']), /WebBundleUpdaterPlugin\(\)[\s\S]*return WebBundleStore\.prepareBeforeBridge\(\)/)
  assert.match(appShellPluginsSwift(['recording']), /static func webRoot\(\) -> URL\? \{\n        return nil/)
  const swiftConfig = appShellConfigSwift(config, env)
  assert.match(swiftConfig, /hotUpdateApply = "next-launch"/)
  assert.match(swiftConfig, /hotUpdateLatestURL = "https:\/\/example\.com\/api\/v1\/app\/releases\/latest\?platform=android-webbundle"/)
  assert.match(swiftConfig, /hotUpdateBundleAppId = "com\.example\.demo"/)
  assert.match(appShellPluginsSwift(['recording']), /NativeRecorderPlugin\(\)/)
  assert.ok(appShellConfigSwift(config, env).includes(`refreshBlockSelector: String? = "${config.ios.pullToRefresh.blockSelector}"`))
})

test('iOS 接收 Web 声明的语言，兼容未声明语言的包', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-localizations-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'appshell-localizations.json')
  assert.deepEqual(readWebLocalizations(dir), [])
  fs.writeFileSync(file, JSON.stringify(['zh-hans', 'en', 'ja', 'ko', 'es', 'fr', 'zh-Hans']))
  assert.deepEqual(readWebLocalizations(dir), ['zh-Hans', 'en', 'ja', 'ko', 'es', 'fr'])
  fs.writeFileSync(file, JSON.stringify(['zh_Hans']))
  assert.throws(() => readWebLocalizations(dir), /appshell-localizations\.json 无效/)
})

test('iOS 语言列表：配置与 Web 声明合并去重，空列表为 null', () => {
  assert.deepEqual(mergeIosLocalizations(['en'], ['zh-Hans', 'en']), ['en', 'zh-Hans'])
  assert.deepEqual(mergeIosLocalizations(undefined, ['zh-Hans']), ['zh-Hans'])
  assert.deepEqual(mergeIosLocalizations(['en'], []), ['en'])
  assert.equal(mergeIosLocalizations(undefined, []), null)
  assert.equal(mergeIosLocalizations(null, []), null)
})

test('目录摘要与清单文件无关、与内容有关', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-digest-'))
  fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>')
  const first = digestDirectory(dir)
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), '{}')
  assert.equal(digestDirectory(dir), first)
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>2</html>')
  assert.notEqual(digestDirectory(dir), first)
})

test('推送：厂商通道占位符带前缀，SDK 带进来的敏感权限被剔除（声明了定位则保留）', () => {
  const push = structuredClone(JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8')))
  push.capabilities = [...push.capabilities, 'push']
  push.push = {
    android: { provider: 'jpush', appKey: 'a'.repeat(24), channels: {
      xiaomi: { appId: '288', appKey: '555' }, oppo: { appId: '1', appKey: 'k', appSecret: 's' }, meizu: { appId: '9', appKey: 'z' },
    } },
    ios: { provider: 'apns', environment: 'development' },
  }
  const cfg = parseConfig(push, '/repo')
  const gradle = pushGradle(cfg)
  assert.deepEqual(gradle.channels, ['xiaomi', 'oppo', 'meizu'])
  assert.equal(gradle.placeholders.OPPO_APPSECRET, 'OP-s')
  assert.equal(gradle.placeholders.MEIZU_APPKEY, 'MZ-z')
  assert.equal(gradle.placeholders.XIAOMI_APPKEY, '555')
  assert.equal(gradle.huaweiServicesFile, null)
  assert.equal(pushGradle(config), null)
  const template = fs.readFileSync(path.join(root, 'templates/android/project/app/src/main/AndroidManifest.xml'), 'utf8')
  const manifest = assembleManifest(template, ['push'], ['notifications'])
  assert.match(manifest, /READ_PHONE_STATE" tools:node="remove"/)
  assert.match(manifest, /ACCESS_FINE_LOCATION" tools:node="remove"/)
  assert.match(manifest, /cn\.jpush\.android\.intent\.RECEIVER_MESSAGE/)
  const withLocation = assembleManifest(template, ['push'], ['notifications', 'location'])
  assert.doesNotMatch(withLocation, /ACCESS_FINE_LOCATION" tools:node="remove"/)
  assert.match(withLocation, /ACCESS_BACKGROUND_LOCATION" tools:node="remove"/)
  assert.match(appShellPluginsJava(['push']), /PushPlugin\.initIfConsented\(activity\)/)
})

test('Android 旧入口名生成 activity-alias（不带 LAUNCHER）', async () => {
  const { legacyActivityAliases } = await import('../src/android.mjs')
  const xml = legacyActivityAliases(['com.example.legacy.MainActivity'])
  assert.match(xml, /android:name="com\.example\.legacy\.MainActivity"/)
  assert.match(xml, /android:targetActivity="\.MainActivity"/)
  assert.doesNotMatch(xml, /category\.LAUNCHER/)
  assert.equal(legacyActivityAliases([]), '')
})

test('iOS 业务扩展：源码进工程、插件被登记、与外壳源码同名时在配置外另行报错', () => {
  const layout = iosLayout(['recording'], ['microphone'], ['ApplePurchasePlugin.swift'])
  assert.ok(layout.sources.includes('ApplePurchasePlugin.swift') && layout.sources.includes('ShellMicrophonePlugin.swift'))
  const swift = appShellPluginsSwift(['recording'], ['ApplePurchasePlugin'])
  assert.match(swift, /bridge\.registerPluginInstance\(ApplePurchasePlugin\(\)\)/)
  assert.doesNotMatch(appShellPluginsSwift(['recording']), /ApplePurchasePlugin/)

  const raw = JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
  const rest = { resources: ['Privacy.bundle'], packages: [{ dir: 'Packages/SDK', product: 'SDK' }], infoPlist: { LSApplicationQueriesSchemes: ['weixin'] },
    entitlements: { 'com.apple.developer.associated-domains': ['applinks:example.com'] }, linkerFlags: ['-ObjC'], buildScripts: [{ name: 'check', script: 'true' }] }
  raw.ios.extension = { dir: 'appshell/ios-extension', plugins: ['ApplePurchasePlugin'], systemCapabilities: ['com.apple.InAppPurchase'], ...rest }
  assert.deepEqual(parseConfig(raw, '/repo').ios.extension.plugins, ['ApplePurchasePlugin'])
  raw.ios.extension.plugins = ['not a class']
  assert.throws(() => parseConfig(raw, '/repo'), /Swift 类名/)
  raw.ios.extension = { dir: 'x', plugins: [], systemCapabilities: [], ...rest, linkerFlags: ['ObjC; rm -rf'] }
  assert.throws(() => parseConfig(raw, '/repo'), /linkerFlags/)
  raw.ios.extension = { dir: 'x', plugins: [], systemCapabilities: [], ...rest, packages: [{ dir: '../up', product: 'SDK' }] }
  assert.throws(() => parseConfig(raw, '/repo'), /仓库内的相对路径/)
  raw.ios.extension = { dir: 'x', plugins: [], systemCapabilities: ['InAppPurchase'], ...rest }
  assert.throws(() => parseConfig(raw, '/repo'), /com\.apple\.InAppPurchase/)
})

test('iOS 微信 / 内购 / 链接：由配置推导，不再靠业务扩展', () => {
  const layout = iosLayout(config.capabilities, config.permissions)
  for (const name of ['WechatRuntime.swift', 'WechatPlugins.swift', 'InAppPurchaseStore.swift', 'InAppPurchasePlugin.swift',
    'AppControlPlugin.swift', 'FileExportPlugin.swift']) assert.ok(layout.sources.includes(name), name)
  assert.ok(layout.resources.includes('WechatOpenSDKPrivacy.bundle'))
  const plugins = appShellPluginsSwift(config.capabilities)
  assert.match(plugins, /registerPluginInstance\(WechatAuthPlugin\(\)\)[\s\S]*registerPluginInstance\(WechatSharePlugin\(\)\)/)
  assert.match(plugins, /registerPluginInstance\(InAppPurchasePlugin\(\)\)/)
  // 启动时就要接住微信回调、监听 Transaction.updates
  assert.match(plugins, /@MainActor\n    static func didFinishLaunching[\s\S]*WechatRuntime\.shared\.start\(\)[\s\S]*InAppPurchaseStore\.shared\.start\(\)/)
  assert.doesNotMatch(appShellPluginsSwift(['recording']), /Wechat|InAppPurchase/)
  const swift = appShellConfigSwift(config, env)
  assert.ok(swift.includes(`wechatAppId = "${config.wechat.appId}"`))
  assert.match(swift, /wechatUniversalLink = "https:\/\/example\.com\/app\/"/)

  const linking = iosLinking(config, config.capabilities)
  assert.deepEqual(linking.urlTypes, [
    { CFBundleURLName: config.ios.bundleId, CFBundleURLSchemes: ['demo'] },
    { CFBundleURLName: 'weixin', CFBundleURLSchemes: [config.wechat.appId] },
  ])
  assert.deepEqual(linking.queriesSchemes, ['weixin', 'weixinULAPI', 'weixinURLParamsAPI'])
  assert.deepEqual(linking.associatedDomains, ['applinks:example.com'])
  assert.deepEqual(linking.systemCapabilities, ['com.apple.InAppPurchase', 'com.apple.AssociatedDomains'])

  // wechat.ios 为 null：iOS 不编入微信，配置常量为空，URL types 里也没有 AppID
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
  raw.wechat.ios = null
  raw.ios.associatedDomains = []
  raw.capabilities = raw.capabilities.filter(name => name !== 'inAppPurchase')
  const noIosWechat = parseConfig(raw, '/repo')
  const { capabilities, skipped } = iosCapabilities(noIosWechat)
  assert.deepEqual(skipped, ['wechat'])
  assert.ok(!iosLayout(capabilities).sources.includes('WechatRuntime.swift'))
  assert.match(appShellConfigSwift(noIosWechat, env), /wechatAppId = ""/)
  assert.deepEqual(iosLinking(noIosWechat, capabilities), {
    urlTypes: [{ CFBundleURLName: config.ios.bundleId, CFBundleURLSchemes: ['demo'] }],
    queriesSchemes: [], associatedDomains: [], systemCapabilities: [],
  })
})

test('iOS FileExport：单块 base64 上限 262144 字节，超限单独报 FILE_EXPORT_CHUNK_TOO_LARGE 且先于解码', () => {
  const swift = fs.readFileSync(path.join(root, 'templates/ios/swift/core/FileExportPlugin.swift'), 'utf8')
  // 与 iOS 2.0.0 及更早壳的 FileDownloads 同一上限：网页一套分块两边都能用
  assert.match(swift, /static let chunkLimit = 262_144\n/)
  const append = swift.slice(swift.indexOf('@objc func append'), swift.indexOf('@objc func save'))
  const sizeCheck = append.indexOf('encoded.utf8.count <= Self.chunkLimit else { throw Failure.chunkTooLarge }')
  assert.ok(sizeCheck > 0, '超限要抛 chunkTooLarge')
  assert.ok(sizeCheck < append.indexOf('Data(base64Encoded:'), '先查大小再解码')
  assert.match(swift, /catch Failure\.chunkTooLarge \{\n\s+call\.reject\([^\n]+"FILE_EXPORT_CHUNK_TOO_LARGE"\)/)
})
