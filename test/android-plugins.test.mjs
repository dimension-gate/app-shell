// 通用能力组 v1（Android）：注册表、Manifest 片段、配置常量与模板发现。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import {
  appShellConfigJava, appShellPluginsJava, assembleManifest, capabilityTemplates,
} from '../src/android.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const templatePath = path.join(root, 'templates/android/project/app/src/main/AndroidManifest.xml')

const PLUGINS = {
  clipboard: 'ClipboardPlugin',
  localNotifications: 'LocalNotificationsPlugin',
  secureStorage: 'SecureStoragePlugin',
  network: 'NetworkPlugin',
  barcodeScanner: 'BarcodeScannerPlugin',
  biometrics: 'BiometricsPlugin',
  audioPlayer: 'AudioPlayerPlugin',
  imagePicker: 'ImagePickerPlugin',
  geolocation: 'GeolocationPlugin',
  screen: 'ScreenPlugin',
  haptics: 'HapticsPlugin',
  privacyScreen: 'PrivacyScreenPlugin',
  fileSaver: 'FileSaverPlugin',
}

function example() {
  return JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
}

/** 在示例配置上启用全部 13 个能力（补齐配置校验要求的权限 / 说明文字）。 */
function allCapabilities() {
  const raw = example()
  raw.capabilities = [...raw.capabilities, ...Object.keys(PLUGINS)]
  raw.permissions = [...new Set([...raw.permissions, 'location'])]
  raw.ios.usageDescriptions = {
    ...raw.ios.usageDescriptions,
    NSLocationWhenInUseUsageDescription: '定位',
  }
  return parseConfig(raw, '/repo')
}

test('Android：13 个能力各自登记对应的 Capacitor 插件', () => {
  const config = allCapabilities()
  const java = appShellPluginsJava(config.capabilities)
  for (const [capability, className] of Object.entries(PLUGINS)) {
    assert.match(java, new RegExp(`registerPlugin\\(${className}\\.class\\)`), capability)
  }
  // 只登记启用的能力
  const onlyScreen = appShellPluginsJava(['screen'])
  assert.match(onlyScreen, /registerPlugin\(ScreenPlugin\.class\)/)
  for (const [capability, className] of Object.entries(PLUGINS)) {
    if (capability === 'screen') continue
    assert.doesNotMatch(onlyScreen, new RegExp(`${className}\\.class`), capability)
  }
})

test('Android：capabilityTemplates 能发现 13 个新能力目录', () => {
  const config = allCapabilities()
  const templates = capabilityTemplates(config)
  for (const capability of Object.keys(PLUGINS)) assert.ok(templates.includes(capability), capability)
  // 没有 Android 目录的能力不出现在模板列表里
  assert.ok(!templates.includes('windows'))
  assert.ok(!templates.includes('inAppPurchase'))
})

test('Android：每个能力目录都有 manifest.json 与插件源码', () => {
  for (const [capability, className] of Object.entries(PLUGINS)) {
    const dir = path.join(root, 'templates/android/capabilities', capability)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    for (const key of ['queries', 'application', 'permissions']) assert.equal(typeof manifest[key], 'string', `${capability}.${key}`)
    const source = path.join(dir, 'main/java/cc/dimensiongate/appshell', `${className}.java`)
    assert.ok(fs.existsSync(source), source)
    const java = fs.readFileSync(source, 'utf8')
    assert.match(java, new RegExp(`@CapacitorPlugin\\(\\s*name = "${className.replace(/Plugin$/, '')}"`), capability)
    assert.match(java, /@PluginMethod/, capability)
  }
})

test('Android：barcodeScanner 片段带 ZXing CaptureActivity', () => {
  const template = fs.readFileSync(templatePath, 'utf8')
  const manifest = assembleManifest(template, ['barcodeScanner'])
  assert.match(manifest, /com\.journeyapps\.barcodescanner\.CaptureActivity/)
  assert.match(manifest, /android:screenOrientation="portrait"/)
  assert.match(manifest, /android:exported="false"/)
  assert.doesNotMatch(assembleManifest(template, []), /com\.journeyapps\.barcodescanner\.CaptureActivity/)
  // 4.3.0 的 IntentIntegrator / IntentResult 在 com.google.zxing.integration.android，
  // 只有 CaptureActivity 在 com.journeyapps.barcodescanner。
  const java = fs.readFileSync(path.join(root,
    'templates/android/capabilities/barcodeScanner/main/java/cc/dimensiongate/appshell/BarcodeScannerPlugin.java'), 'utf8')
  assert.match(java, /import com\.google\.zxing\.integration\.android\.IntentIntegrator;/)
  assert.match(java, /import com\.google\.zxing\.integration\.android\.IntentResult;/)
  assert.match(java, /import com\.journeyapps\.barcodescanner\.CaptureActivity;/)
})

test('Android：android.urlSchemes 为每个 scheme 生成 VIEW intent-filter', () => {
  const template = fs.readFileSync(templatePath, 'utf8')
  const manifest = assembleManifest(template, [], [], [], 'jpush', ['myapp', 'demo-push'])
  assert.equal(manifest.match(/android\.intent\.action\.VIEW/g)?.length, 2)
  assert.match(manifest, /<data android:scheme="myapp" \/>/)
  assert.match(manifest, /<data android:scheme="demo-push" \/>/)
  assert.match(manifest, /android\.intent\.category\.BROWSABLE/)
  assert.doesNotMatch(manifest, /<!-- appshell:urlschemes -->/)
  // 没有配置时不留标记、不生成 intent-filter
  const bare = assembleManifest(template, [])
  assert.doesNotMatch(bare, /<!-- appshell:urlschemes -->/)
  assert.doesNotMatch(bare, /<data android:scheme=/)
})

test('Android：AppShellConfig 带 VERSION_NAME / VERSION_CODE（含 versionCodeBase）与 LINK_SCHEMES', () => {
  const config = allCapabilities()
  config.android.versionCodeBase = 1000
  config.android.urlSchemes = ['myapp', 'demo-push']
  const java = appShellConfigJava(config, environment(config, 'test'))
  assert.match(java, new RegExp(`VERSION_NAME = "${config.app.version.replace(/\./g, '\\.')}"`))
  // 报给网页的 build 必须和实际打包的 versionCode 一致（versionCode + versionCodeBase）
  assert.match(java, new RegExp(`VERSION_CODE = ${config.android.versionCode + 1000};`))
  assert.match(java, /LINK_SCHEMES = \{ "myapp", "demo-push" \}/)
})

test('Android：新能力的 Manifest 权限只通过现有机制出现一次', () => {
  const template = fs.readFileSync(templatePath, 'utf8')
  const config = allCapabilities()
  const manifest = assembleManifest(template, capabilityTemplates(config), config.permissions)
  assert.match(manifest, /android\.permission\.CAMERA"/)
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS"/)
  assert.match(manifest, /ACCESS_FINE_LOCATION/)
  assert.equal(manifest.match(/android\.permission\.CAMERA"/g)?.length, 1)
  assert.equal(manifest.match(/android\.permission\.POST_NOTIFICATIONS"/g)?.length, 1)
  // 能力片段自己的普通权限
  assert.match(manifest, /android\.permission\.VIBRATE"/)
  assert.match(manifest, /android\.permission\.USE_BIOMETRIC"/)
  assert.match(manifest, /\.LocalNotificationsReceiver/)
})

test('Android：深链交给 AppControl 静态队列，快捷方式逻辑保留', () => {
  const activity = fs.readFileSync(path.join(root,
    'templates/android/project/app/src/main/java/cc/dimensiongate/appshell/MainActivity.java'), 'utf8')
  assert.match(activity, /AppControlPlugin\.enqueueLink\(getIntent\(\)\)/)
  assert.match(activity, /AppControlPlugin\.enqueueLink\(intent\)/)
  assert.match(activity, /openShortcut\(getIntent\(\)\)/)
  assert.match(activity, /openShortcut\(intent\)/)
  const appControl = fs.readFileSync(path.join(root,
    'templates/android/project/app/src/main/java/cc/dimensiongate/appshell/AppControlPlugin.java'), 'utf8')
  assert.match(appControl, /public void getInfo\(PluginCall call\)/)
  assert.match(appControl, /public void takePendingLinks\(PluginCall call\)/)
  assert.match(appControl, /public void share\(PluginCall call\)/)
  assert.match(appControl, /put\("links", array\)/)
})

test('Android：SecureStorage 由 Keystore 生成 IV，不回传 nonce', () => {
  const java = fs.readFileSync(path.join(root,
    'templates/android/capabilities/secureStorage/main/java/cc/dimensiongate/appshell/SecureStoragePlugin.java'), 'utf8')
  // 向 Keystore GCM 显式传 IV 会被拒为 CALLER_NONCE_PROHIBITED，必须让 cipher 自己生成。
  assert.match(java, /cipher\.init\(Cipher\.ENCRYPT_MODE, secretKey\(\)\)/)
  assert.match(java, /byte\[\] iv = cipher\.getIV\(\);/)
  assert.doesNotMatch(java, /new SecureRandom/)
  assert.doesNotMatch(java, /IV_BYTES/)
  assert.doesNotMatch(java, /ENCRYPT_MODE, secretKey\(\), new GCMParameterSpec/)
  // 解密与存储格式保持兼容：iv:ciphertext，解密仍用同 IV 的 GCMParameterSpec。
  assert.match(java, /cipher\.init\(Cipher\.DECRYPT_MODE, secretKey\(\), new GCMParameterSpec\(TAG_BITS, iv\)\)/)
  assert.match(java, /Base64\.encodeToString\(iv, Base64\.NO_WRAP\) \+ ":" \+ Base64\.encodeToString\(encrypted, Base64\.NO_WRAP\)/)
})

test('Android：冷启动深链只入队一次（bridge 初始化期间的 onNewIntent 被跳过）', () => {
  const activity = fs.readFileSync(path.join(root,
    'templates/android/project/app/src/main/java/cc/dimensiongate/appshell/MainActivity.java'), 'utf8')
  assert.match(activity, /private boolean creatingBridge;/)
  // try/finally 只包住 super.onCreate，且 finally 一定复位，异常路径也不会卡在创建态。
  assert.match(activity, /try \{\s*creatingBridge = true;\s*super\.onCreate\(savedInstanceState\);\s*\} finally \{\s*creatingBridge = false;\s*\}/)
  assert.match(activity, /if \(creatingBridge\) return;/)
  // 只有两个入队点：onCreate 的首次创建分支，和 onNewIntent 的非初始化分支。
  assert.equal(activity.match(/AppControlPlugin\.enqueueLink\(/g)?.length, 2)
  assert.match(activity, /if \(savedInstanceState == null\) \{\s*AppControlPlugin\.enqueueLink\(getIntent\(\)\);\s*openShortcut\(getIntent\(\)\);\s*\}/)
})

test('Android：新增能力按需引入 Gradle 依赖', () => {
  const gradle = fs.readFileSync(path.join(root, 'templates/android/project/app/build.gradle'), 'utf8')
  assert.match(gradle, /if \(capabilities\.contains\('barcodeScanner'\)\) \{\s*implementation 'com\.journeyapps:zxing-android-embedded:4\.3\.0'/)
  assert.match(gradle, /if \(capabilities\.contains\('biometrics'\)\) \{\s*implementation 'androidx\.biometric:biometric:1\.1\.0'/)
  assert.match(gradle, /if \(capabilities\.contains\('audioPlayer'\)\) \{\s*implementation 'androidx\.media:media:1\.7\.0'/)
})
