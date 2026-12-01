import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, ConfigError, environment } from '../src/config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readExample = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
/** 公开版不再有内部发布字段；示例仍被同步维护时也不让测试依赖它们。 */
function withoutRetiredFields(raw) {
  delete raw.release
  for (const env of Object.values(raw.environments)) delete env.artifactEnvironment
  return raw
}
const example = () => withoutRetiredFields(readExample('examples/demo/appshell.config.json'))
/** 单环境 Demo 之外，保留一份历史多环境配置，覆盖 --env 选择与逐环境字段。 */
const multiExample = () => withoutRetiredFields(readExample('test/fixtures/demo-multi-env/appshell.config.json'))

test('Demo 示例配置通过校验', () => {
  const config = parseConfig(example(), '/repo')
  assert.equal(config.engine, 'webview')
  assert.equal(config.android.applicationId, 'com.example.demo')
  assert.deepEqual(environment(config, 'test').buildEnv, { DEMO_ENV: 'test-public' })
})

test('schema 1 的两种引擎都不需要 release / artifactEnvironment', () => {
  assert.doesNotThrow(() => parseConfig(example(), '/repo'))
  const nsh = withoutRetiredFields(readExample('examples/nsh-hello/appshell.config.json'))
  const config = parseConfig(nsh, '/repo')
  assert.equal(config.engine, 'nsh')
  assert.doesNotThrow(() => environment(config, 'test'))
})

test('schema 2、release 与每环境 artifactEnvironment 都按未知字段拒绝，不静默忽略', () => {
  const cases = [
    [c => { c.schemaVersion = 2 }, /schemaVersion: 只支持 1/],
    [c => { c.release = { artifactService: 'https://example.com', artifactProject: 'demo' } }, /release: 未知字段/],
    [c => { c.environments.test.artifactEnvironment = 'test' }, /artifactEnvironment: 未知字段/],
  ]
  for (const [mutate, expected] of cases) {
    const webview = example(); mutate(webview)
    assert.throws(() => parseConfig(webview, '/repo'), expected)
    const nsh = withoutRetiredFields(readExample('examples/nsh-hello/appshell.config.json')); mutate(nsh)
    assert.throws(() => parseConfig(nsh, '/repo'), expected)
  }
})

test('缺字段、多字段都直接报错，不补默认值', () => {
  const missing = example(); delete missing.android.storageDir
  assert.throws(() => parseConfig(missing, '/repo'), /android\.storageDir: 缺失/)
  const extra = example(); extra.app.icon = 'x.png'
  assert.throws(() => parseConfig(extra, '/repo'), /app\.icon: 未知字段/)
})

test('0.18.0 新增的键一律必填：缺了报缺失，不用写 null（数组写 []），不能省略', () => {
  const cases = [
    [c => delete c.workspace, /\(root\)\.workspace: 缺失/],
    [c => delete c.ios.urlSchemes, /ios\.urlSchemes: 缺失/],
    [c => delete c.ios.associatedDomains, /ios\.associatedDomains: 缺失/],
    [c => delete c.wechat.ios, /wechat\.ios: 缺失/],
    [c => delete c.environments.test.desktop.devTools, /environments\.test\.desktop\.devTools: 缺失/],
    [c => delete c.desktop.tray, /desktop\.tray: 缺失/],
    [c => delete c.desktop.legacySitePortFile, /desktop\.legacySitePortFile: 缺失/],
    [c => delete c.desktop.installReceipt, /desktop\.installReceipt: 缺失/],
    [c => delete c.desktop.recordingDirectory, /desktop\.recordingDirectory: 缺失/],
    [c => delete c.miniprogram.routes, /miniprogram\.routes: (缺失|必须显式配置)/],
    [c => delete c.miniprogram.share, /miniprogram\.share: (缺失|必须显式配置)/],
    [c => delete c.miniprogram.sitemap, /miniprogram\.sitemap: (缺失|必须显式配置)/],
    [c => delete c.miniprogram.actions, /miniprogram\.actions: (缺失|必须显式配置)/],
  ]
  for (const [mutate, error] of cases) {
    const config = example(); mutate(config)
    assert.throws(() => parseConfig(config, '/repo'), error)
  }
  // 开了 recording 时 recordingDirectory 不能是 null（没开 recording 时只能是 null，见 capabilities-v2-mobile.test.mjs）
  const nullDirectory = example(); nullDirectory.desktop.recordingDirectory = null
  assert.throws(() => parseConfig(nullDirectory, '/repo'), /desktop\.recordingDirectory/)
})

test('通用后台能力与候选原生键：可选字段校验，Android versionCodeBase 由生成器消费', async () => {
  const raw = example()
  raw.capabilities = ['backgroundCall', 'backgroundCamera', 'pencilDrawing']
  raw.permissions = ['camera', 'notifications']
  raw.wechat = null
  raw.ios.usageDescriptions = { NSCameraUsageDescription: 'camera' }
  raw.strings = { backAgainToDesktop: '返回桌面' }
  raw.android.versionCodeBase = 1000000
  raw.ios.requiresFullScreen = true
  raw.ios.localizations = ['en', 'zh-Hans']
  raw.ios.keyboardScrollLock = true
  raw.android.hotUpdate = null
  raw.ios.hotUpdate = null
  raw.ios.backgroundRecording = false
  raw.desktop.hotUpdate = null
  raw.desktop.tray = null
  raw.desktop.recordingDirectory = null
  const config = parseConfig(raw, '/repo')
  assert.equal(config.android.versionCodeBase, 1000000)
  assert.deepEqual(config.ios.localizations, ['en', 'zh-Hans'])
  const { androidVersionCode } = await import('../src/android.mjs')
  assert.equal(androidVersionCode(config), 1000002)
  for (const mutate of [
    rawConfig => { rawConfig.android.versionCodeBase = -1 },
    rawConfig => { rawConfig.ios.requiresFullScreen = 'yes' },
    rawConfig => { rawConfig.ios.localizations = ['en', 'en'] },
    rawConfig => { rawConfig.ios.keyboardScrollLock = 1 },
  ]) {
    const bad = structuredClone(raw)
    mutate(bad)
    assert.throws(() => parseConfig(bad, '/repo'), ConfigError)
  }
})

test('能力组与依赖字段联动', () => {
  const noWechat = example(); noWechat.capabilities = ['recording']
  assert.throws(() => parseConfig(noWechat, '/repo'), /wechat: 未启用 wechat 能力时必须写 null/)
  noWechat.wechat = null
  assert.throws(() => parseConfig(noWechat, '/repo'), /android\.hotUpdate: 没有开 hotUpdate 能力组时写 null/)
  noWechat.android.hotUpdate = null
  assert.throws(() => parseConfig(noWechat, '/repo'), /ios\.hotUpdate: 没有开 hotUpdate 能力组时写 null/)
  noWechat.ios.hotUpdate = null
  assert.throws(() => parseConfig(noWechat, '/repo'), /desktop\.tray: 没有开 system 能力组时写 null/)
  noWechat.desktop.tray = null
  assert.throws(() => parseConfig(noWechat, '/repo'), /desktop\.hotUpdate: 没有开 hotUpdate 能力组时写 null/)
  noWechat.desktop.hotUpdate = null
  assert.doesNotThrow(() => parseConfig(noWechat, '/repo'))
  const missingEnvUrl = multiExample(); delete missingEnvUrl.android.hotUpdate.latestUrl.prod
  assert.throws(() => parseConfig(missingEnvUrl, '/repo'), /android\.hotUpdate\.latestUrl\.prod/)
  const noHotConfig = example(); noHotConfig.desktop.hotUpdate = null
  assert.throws(() => parseConfig(noHotConfig, '/repo'), /desktop\.hotUpdate: 必须是对象/)
  const noMic = example(); delete noMic.ios.usageDescriptions.NSMicrophoneUsageDescription
  assert.throws(() => parseConfig(noMic, '/repo'), /NSMicrophoneUsageDescription/)
  const bgWithoutRecording = example(); bgWithoutRecording.capabilities = ['hotUpdate']; bgWithoutRecording.wechat = null
  delete bgWithoutRecording.strings.recordingNotificationChannel; delete bgWithoutRecording.strings.recordingNotificationTitle
  delete bgWithoutRecording.strings.recordingNotificationText
  assert.throws(() => parseConfig(bgWithoutRecording, '/repo'), /ios\.backgroundRecording: 需要先启用 recording 能力/)
  const unknown = example(); unknown.capabilities = ['bluetooth-le']
  assert.throws(() => parseConfig(unknown, '/repo'), /未知能力 bluetooth-le/)
})

test('移动端 hotUpdate.apply 只接受 next-launch：prompt 报迁移提示，原生自动更新仍生成', async () => {
  for (const platform of ['android', 'ios']) {
    const config = example()
    config[platform].hotUpdate.apply = 'prompt'
    assert.throws(() => parseConfig(config, '/repo'), /prompt/)
    assert.throws(() => parseConfig(config, '/repo'), /next-launch/)
  }
  const unsupported = example()
  unsupported.android.hotUpdate.apply = 'manual'
  assert.throws(() => parseConfig(unsupported, '/repo'), /android\.hotUpdate\.apply: next-launch/)

  // 默认 fixture 是 next-launch：生成的原生常量继续保留原生自动更新
  const config = parseConfig(example(), '/repo')
  const { appShellConfigJava } = await import('../src/android.mjs')
  const { appShellConfigSwift } = await import('../src/ios.mjs')
  assert.match(appShellConfigJava(config, environment(config, 'test')), /HOT_UPDATE_APPLY = "next-launch";/)
  assert.match(appShellConfigSwift(config, environment(config, 'test')), /static let hotUpdateApply = "next-launch"/)

  // 桌面 prompt 语义不变
  const desktop = example()
  desktop.desktop.hotUpdate.apply = 'prompt'
  assert.doesNotThrow(() => parseConfig(desktop, '/repo'))
})

test('拒绝会注入原生代码的值', () => {
  const badPath = example(); badPath.navigation.shortcuts[0].path = "/');alert(1);//"
  assert.throws(() => parseConfig(badPath, '/repo'), ConfigError)
  const badIcon = example(); badIcon.navigation.shortcuts[0].icon = 'R.drawable.evil'
  assert.throws(() => parseConfig(badIcon, '/repo'), /只支持系统图标/)
  const escape = example(); escape.android.resources = '../secrets'
  assert.throws(() => parseConfig(escape, '/repo'), /相对路径/)
  const reserved = example(); reserved.environments.test.buildEnv.APPSHELL_ENV = 'x'
  assert.throws(() => parseConfig(reserved, '/repo'), /保留/)
})

test('未知环境报出可选项', () => {
  const config = parseConfig(multiExample(), '/repo')
  assert.throws(() => environment(config, 'staging'), /test, pre, prod/)
  assert.throws(() => environment(config, undefined), /--env/)
})

test('权限声明驱动 iOS 说明文字：缺的报错，多余的也报错', () => {
  const noMic = example(); noMic.permissions = ['camera', 'notifications', 'photos']
  assert.throws(() => parseConfig(noMic, '/repo'), /启用 recording 能力时必须声明 microphone/)
  const missing = example(); delete missing.ios.usageDescriptions.NSCameraUsageDescription
  assert.throws(() => parseConfig(missing, '/repo'), /NSCameraUsageDescription: 声明了对应权限时必填/)
  const extra = example(); extra.ios.usageDescriptions.NSLocationWhenInUseUsageDescription = '定位'
  assert.throws(() => parseConfig(extra, '/repo'), /没有声明对应权限/)
})

test('push 能力：极光 + 厂商通道 + APNs 环境', () => {
  const push = example()
  push.capabilities = [...push.capabilities, 'push']
  push.push = {
    android: { provider: 'jpush', appKey: '0123456789abcdef01234567', channels: {
      xiaomi: { appId: '2882303761520000000', appKey: '5552000000000' },
      huawei: { servicesFile: 'appshell/agconnect-services.json' },
    } },
    ios: { provider: 'apns', environment: 'production' },
  }
  assert.doesNotThrow(() => parseConfig(push, '/repo'))
  const noNotifications = structuredClone(push); noNotifications.permissions = ['microphone', 'camera', 'photos']
  assert.throws(() => parseConfig(noNotifications, '/repo'), /必须声明 notifications/)
  const badChannel = structuredClone(push); badChannel.push.android.channels.fcm = {}
  assert.throws(() => parseConfig(badChannel, '/repo'), /未知厂商通道/)
  const badKey = structuredClone(push); badKey.push.android.appKey = 'nope'
  assert.throws(() => parseConfig(badKey, '/repo'), /24 位十六进制/)
  const missingField = structuredClone(push); delete missingField.push.android.channels.xiaomi.appKey
  assert.throws(() => parseConfig(missingField, '/repo'), /xiaomi\.appKey: 缺失/)
  const stray = example(); stray.push = { android: {}, ios: {} }
  assert.throws(() => parseConfig(stray, '/repo'), /未启用 push 能力时必须写 null/)
})

test('Web 版本来源：环境变量没设就报错，不回退 package.json', async () => {
  const { webVersion } = await import('../src/config.mjs')
  const config = { root, web: { version: { env: 'APPSHELL_WEB_VERSION' } } }
  delete process.env.APPSHELL_WEB_VERSION
  assert.throws(() => webVersion(config), /环境变量 APPSHELL_WEB_VERSION 必须是三段式版本号，当前：未设置/)
  process.env.APPSHELL_WEB_VERSION = '1.0.1500'
  assert.equal(webVersion(config), '1.0.1500')
  process.env.APPSHELL_WEB_VERSION = 'abc'
  assert.throws(() => webVersion(config), /三段式/)
  process.env.APPSHELL_WEB_VERSION = 'NOT-A-VERSION-SENTINEL'
  assert.throws(() => webVersion(config), error => !error.message.includes('SENTINEL'))
  delete process.env.APPSHELL_WEB_VERSION
  const both = example(); both.web.version = { env: 'X', packageJson: 'package.json' }
  assert.throws(() => parseConfig(both, '/repo'), /其中一个/)
})

test('iOS：自己的版本线必填；App Store Connect 密钥三个变量要么都给要么都不给', async () => {
  const { ascKeyFromEnv } = await import('../src/ios.mjs')
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
  assert.equal(parseConfig(raw, '/repo').ios.version, '0.1.0')
  delete raw.ios.version
  assert.throws(() => parseConfig(raw, '/repo'), /ios\.version/)
  assert.equal(ascKeyFromEnv({}), null)
  assert.throws(() => ascKeyFromEnv({ APPSHELL_ASC_KEY_ID: 'ABC' }), error => /要么都给/.test(error.message) && !error.message.includes('ABC'))
  assert.throws(() => ascKeyFromEnv({ APPSHELL_ASC_KEY_PATH: '/nope.p8', APPSHELL_ASC_KEY_ID: 'A', APPSHELL_ASC_ISSUER_ID: 'B' }), /已存在的普通文件/)
})

test('iOS 链接与微信通用链接：必填、格式、与关联域名联动', () => {
  const missing = example(); delete missing.ios.urlSchemes
  assert.throws(() => parseConfig(missing, '/repo'), /ios\.urlSchemes: 缺失/)
  const noDomains = example(); delete noDomains.ios.associatedDomains
  assert.throws(() => parseConfig(noDomains, '/repo'), /ios\.associatedDomains: 缺失/)
  const noWechatIos = example(); delete noWechatIos.wechat.ios
  assert.throws(() => parseConfig(noWechatIos, '/repo'), /wechat\.ios: 缺失/)
  const badScheme = example(); badScheme.ios.urlSchemes = ['ExampleApp://']
  assert.throws(() => parseConfig(badScheme, '/repo'), /ios\.urlSchemes\[0\]/)
  const wechatScheme = example(); wechatScheme.ios.urlSchemes = [wechatScheme.wechat.appId]
  assert.throws(() => parseConfig(wechatScheme, '/repo'), /由 wechat 能力组登记/)
  const badDomain = example(); badDomain.ios.associatedDomains = ['example.com']
  assert.throws(() => parseConfig(badDomain, '/repo'), /applinks:example\.com/)
  const badLink = example(); badLink.wechat.ios.universalLink = 'https://example.com/app?x=1'
  assert.throws(() => parseConfig(badLink, '/repo'), /wechat\.ios\.universalLink/)
  const undeclared = example(); undeclared.ios.associatedDomains = []
  assert.throws(() => parseConfig(undeclared, '/repo'), /要求声明 applinks:example\.com/)
  const offIos = example(); offIos.wechat.ios = null; offIos.ios.associatedDomains = []
  assert.doesNotThrow(() => parseConfig(offIos, '/repo'))
  const unknownCap = example(); unknownCap.capabilities.push('storeKit')
  assert.throws(() => parseConfig(unknownCap, '/repo'), /未知能力 storeKit/)
})

test('iOS 扩展目录：资源名不能是 . / ..，扩展目录不能是仓库根目录', () => {
  const withExtension = () => {
    const raw = example()
    raw.ios.extension = {
      dir: 'appshell/ios-extension',
      plugins: [],
      systemCapabilities: [],
      resources: ['Foo.bundle'],
      packages: [],
      infoPlist: {},
      entitlements: {},
      linkerFlags: [],
      buildScripts: [],
    }
    return raw
  }
  assert.doesNotThrow(() => parseConfig(withExtension(), '/repo'))
  for (const name of ['..', '.', '...']) {
    const raw = withExtension()
    raw.ios.extension.resources = [name]
    assert.throws(() => parseConfig(raw, '/repo'), /扩展目录下的文件名，不能是 \. 或 \.\./)
  }
  for (const dir of ['.', './']) {
    const raw = withExtension()
    raw.ios.extension.dir = dir
    assert.throws(() => parseConfig(raw, '/repo'), /必须是仓库内的子目录，不能是仓库根目录/)
  }
})

test('Web 版本来源：package.json 读不到时是配置错误而不是原始 ENOENT', async () => {
  const { webVersion } = await import('../src/config.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-webversion-'))
  assert.throws(
    () => webVersion({ root: dir, web: { version: { env: null, packageJson: 'missing.json' } } }),
    error => error instanceof ConfigError && /读取 missing\.json 的 version 失败/.test(error.message),
  )
})
