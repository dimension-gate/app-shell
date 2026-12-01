// iOS：Capacitor 官方 CocoaPods 模板（cap add ios）+ 外壳 Swift 源码 + 业务图标 → .appshell/ios。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { buildWeb, MANIFEST_FILE } from './web.mjs'
import {
  TEMPLATES, fail, log, run, copyDir, linkCapacitor, cap, workDir, outDir, artifactName, writeSha256, xcodeprojRuby,
} from './util.mjs'

const TEMPLATE = path.join(TEMPLATES, 'ios')

export function readWebLocalizations(webDir) {
  const file = path.join(webDir, 'appshell-localizations.json')
  if (!fs.existsSync(file)) return []
  try {
    const languages = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(languages) || !languages.length || languages.some(language => typeof language !== 'string')) {
      throw new Error('必须是非空的语言标识数组')
    }
    return Intl.getCanonicalLocales(languages)
  } catch (error) {
    fail(`${file} 无效：${error.message}`)
  }
}

/** ios.localizations 与 Web 产物声明的语言合并去重；空列表返回 null，configure.rb 不写空 CFBundleLocalizations。 */
export function mergeIosLocalizations(configured, fromWeb) {
  const merged = [...new Set([...(configured ?? []), ...fromWeb])]
  return merged.length ? merged : null
}

const SOURCES = {
  core: ['ShellHostViewController.swift', 'ShellWebViewController.swift', 'ShellPageRefreshController.swift',
    'ShellBinaryUploadHTTP.swift', 'StatusBarThemePlugin.swift', 'ShellProbe.swift', 'PermissionsPlugin.swift',
    'AppDelegate.swift', 'AppShellLinks.swift', 'AppControlPlugin.swift', 'FileExportPlugin.swift',
    'WebViewKeyboardScroll.swift', 'WebViewViewportRecovery.swift'],
  wechat: ['WechatRuntime.swift', 'WechatPlugins.swift'],
  inAppPurchase: ['InAppPurchaseStore.swift', 'InAppPurchasePlugin.swift'],
  backgroundUpload: ['BackgroundUploadPlugin.swift', 'BackgroundUploadManager.swift'],
  backgroundCall: ['BackgroundCallPlugin.swift', 'BackgroundCallCompanion.swift'],
  backgroundCamera: ['BackgroundCamera.swift', 'BackgroundCameraPlugin.swift'],
  pencilDrawing: ['PencilDrawingInteraction.swift', 'PencilDrawingPolicy.swift', 'PencilScribbleSuspension.swift'],
  push: ['PushManager.swift', 'PushPlugin.swift'],
  recording: ['ShellMicrophonePlugin.swift', 'SimulatorMicrophonePlugin.swift', 'NativeRecorderPlugin.swift',
    'RecorderSession.swift', 'NativeRecorderRecovery.swift'],
  hotUpdate: ['WebBundleUpdaterPlugin.swift', 'WebBundleStore.swift', 'ShellZip.swift'],
  screenCapture: ['ScreenCapturePlugin.swift', 'ScreenLease.swift', 'ScreenReplay.swift', 'AppShellScreenConfig.swift'],
  // 通用能力组（与 Android / 桌面 / 鸿蒙同名同语义）
  clipboard: ['ClipboardPlugin.swift'],
  localNotifications: ['LocalNotificationsPlugin.swift', 'LocalNotificationCenter.swift'],
  secureStorage: ['SecureStoragePlugin.swift'],
  network: ['NetworkPlugin.swift'],
  barcodeScanner: ['BarcodeScannerPlugin.swift'],
  biometrics: ['BiometricsPlugin.swift'],
  audioPlayer: ['AudioPlayerPlugin.swift'],
  imagePicker: ['ImagePickerPlugin.swift'],
  geolocation: ['GeolocationPlugin.swift'],
  screen: ['ScreenPlugin.swift'],
  haptics: ['HapticsPlugin.swift'],
  privacyScreen: ['PrivacyScreenPlugin.swift'],
  fileSaver: ['FileSaverPlugin.swift'],
}
// 广播上传扩展（screenCapture）的源码：扩展专有的 + 与 App 共用的租约 / 回放 + 生成的配置
const BROADCAST_SOURCES = ['SampleHandler.swift', 'ReplayVideoFrame.swift']
const BROADCAST_SHARED = ['ScreenLease.swift', 'ScreenReplay.swift']
// 广播扩展推 RTMP 用 HaishinKit；版本钉死
export const HAISHINKIT = { url: 'https://github.com/HaishinKit/HaishinKit.swift.git', version: '2.2.5', products: ['HaishinKit', 'RTMPHaishinKit'] }

/** 广播扩展的标识：扩展 Bundle ID 与 App Group 都由主 App 的 Bundle ID 推出，不单独配置。 */
export function broadcastIdentity(config) {
  return { bundleId: `${config.ios.bundleId}.broadcast`, appGroup: `group.${config.ios.bundleId}` }
}

export function appShellScreenConfigSwift(config) {
  const id = broadcastIdentity(config)
  return `// 由 appshell prebuild 生成，来源：appshell.config.json screenCapture。主 App 与广播扩展共用。不要手改。
enum AppShellScreenConfig {
    static let appGroup = ${JSON.stringify(id.appGroup)}
    static let extensionBundleId = ${JSON.stringify(id.bundleId)}
    static let allowedHosts: [String] = [${config.screenCapture.allowedHosts.map(h => JSON.stringify(h)).join(', ')}]
    static let stoppedMessage = ${JSON.stringify(`屏幕共享已停止，请回到 ${config.app.name} 重新开始`)}
    static let startInAppMessage = ${JSON.stringify(`请先在 ${config.app.name} 里发起屏幕共享`)}
}
`
}
const RESOURCES = { recording: ['SimulatorMicrophone.js'], wechat: ['WechatOpenSDKPrivacy.bundle'] }
// 微信开放 SDK：本地 Swift Package（二进制由 SPM 从腾讯官方地址下载、校验和钉死），拷到生成工程的 ios/appshell-packages 下
export const WECHAT_PACKAGE = { dir: 'appshell-packages/WechatOpenSDK', product: 'WechatOpenSDK' }
// 微信要求的查询白名单（判断是否安装、拉起微信）
export const WECHAT_QUERY_SCHEMES = ['weixin', 'weixinULAPI', 'weixinURLParamsAPI']

const PERMISSION_SOURCES = {
  microphone: 'MicrophonePermission.swift',
  camera: 'CameraPermission.swift',
  notifications: 'NotificationsPermission.swift',
  photos: 'PhotosPermission.swift',
  location: 'LocationPermission.swift',
}

/**
 * 这次 iOS 工程实际编入的能力组：wechat 只有配置了 wechat.ios（通用链接）才编入。
 * 返回 { capabilities, skipped }；skipped 是开了但 iOS 不编入的（Web 侧按插件是否存在降级）。
 */
export function iosCapabilities(config) {
  const skipped = config.capabilities.filter(name => name === 'wechat' && config.wechat.ios === null)
  return { capabilities: config.capabilities.filter(name => !skipped.includes(name)), skipped }
}

export function iosLayout(capabilities, permissions = [], extensionSources = []) {
  const groups = ['core', ...capabilities.filter(name => SOURCES[name])]
  return {
    groups,
    permissionSources: permissions.map(name => PERMISSION_SOURCES[name]),
    sources: [...groups.flatMap(name => SOURCES[name]), ...permissions.map(name => PERMISSION_SOURCES[name]),
      'AppShellConfig.swift', 'AppShellPlugins.swift', 'AppShellPermissions.swift', ...extensionSources],
    resources: groups.flatMap(name => RESOURCES[name] ?? []),
  }
}

/** Info.plist 的 URL types、查询白名单与 entitlements 的关联域名、系统能力：全部由配置推导。 */
export function iosLinking(config, capabilities) {
  const wechat = capabilities.includes('wechat')
  const urlTypes = [
    ...(config.ios.urlSchemes.length ? [{ CFBundleURLName: config.ios.bundleId, CFBundleURLSchemes: config.ios.urlSchemes }] : []),
    ...(wechat ? [{ CFBundleURLName: 'weixin', CFBundleURLSchemes: [config.wechat.appId] }] : []),
  ]
  return {
    urlTypes,
    queriesSchemes: wechat ? WECHAT_QUERY_SCHEMES : [],
    associatedDomains: config.ios.associatedDomains,
    systemCapabilities: [
      ...(capabilities.includes('inAppPurchase') ? ['com.apple.InAppPurchase'] : []),
      ...(config.ios.associatedDomains.length ? ['com.apple.AssociatedDomains'] : []),
    ],
  }
}

export function appShellConfigSwift(config, env) {
  const refresh = config.ios.pullToRefresh
  const hot = config.capabilities.includes('hotUpdate') ? config.ios.hotUpdate : null
  const wechat = iosCapabilities(config).capabilities.includes('wechat')
  return `// 由 appshell prebuild 生成，来源：appshell.config.json。不要手改。
enum AppShellConfig {
    static let appName = ${JSON.stringify(config.app.name)}
    static let appVersion = ${JSON.stringify(config.ios.version)}
    static let appBuild = ${config.ios.buildNumber}
    static let environment = ${JSON.stringify(env.name)}
    static let pullToRefresh = ${refresh.enabled}
    static let refreshBlockSelector: String? = ${refresh.blockSelector === null ? 'nil' : JSON.stringify(refresh.blockSelector)}
    static let keyboardScrollLock = ${config.ios.keyboardScrollLock ?? false}
    static let requiresFullScreen = ${config.ios.requiresFullScreen ?? false}
    static let apnsEnvironment = ${JSON.stringify(config.push?.ios.environment ?? '')}
    // 热更新（没开 hotUpdate 能力组时为空，相关代码也不进工程）
    static let hotUpdateApply = ${JSON.stringify(hot ? hot.apply : '')}
    static let hotUpdateLatestURL = ${JSON.stringify(hot ? hot.latestUrl[env.name] : '')}
    static let hotUpdateBundleAppId = ${JSON.stringify(hot ? hot.bundleAppId : '')}
    // 微信（没开 wechat 能力组或没配 wechat.ios 时为空，相关代码也不进工程）
    static let wechatAppId = ${JSON.stringify(wechat ? config.wechat.appId : '')}
    static let wechatUniversalLink = ${JSON.stringify(wechat ? config.wechat.ios.universalLink : '')}
}
`
}

const PERMISSION_TYPES = {
  microphone: 'MicrophonePermission', camera: 'CameraPermission', notifications: 'NotificationsPermission',
  photos: 'PhotosPermission', location: 'LocationPermission',
}

export function appShellPermissionsSwift(permissions) {
  return `// 由 appshell prebuild 生成：appshell.config.json 声明的权限。不要手改。
enum AppShellPermissions {
    static let all: [ShellPermission] = [${permissions.map(name => `${PERMISSION_TYPES[name]}()`).join(', ')}]
}
`
}

export function appShellPluginsSwift(capabilities, extensionPlugins = []) {
  const lines = []
  const launch = []
  const background = []
  const registered = []
  let webRoot = '        return nil'
  const registerFailed = []
  if (capabilities.includes('backgroundUpload')) {
    lines.push('        bridge.registerPluginInstance(BackgroundUploadPlugin())')
    launch.push('        BackgroundUploadManager.shared.reconnect()')
    background.push('        if BackgroundUploadManager.shared.handleEvents(identifier, completion) { return true }')
  }
  if (capabilities.includes('push')) {
    lines.push('        bridge.registerPluginInstance(PushPlugin())')
    launch.push('        PushManager.shared.didFinishLaunching(application)')
    registered.push('        PushManager.shared.didRegister(token)')
    registerFailed.push('        PushManager.shared.didFailToRegister(error)')
  }
  if (capabilities.includes('hotUpdate')) {
    lines.push('        bridge.registerPluginInstance(WebBundleUpdaterPlugin())')
    webRoot = '        return WebBundleStore.prepareBeforeBridge()'
  }
  if (capabilities.includes('screenCapture')) {
    lines.push('        bridge.registerPluginInstance(ScreenCapturePlugin())')
  }
  if (capabilities.includes('backgroundCall')) {
    lines.push('        bridge.registerPluginInstance(BackgroundCallPlugin())')
  }
  if (capabilities.includes('backgroundCamera')) {
    lines.push('        bridge.registerPluginInstance(BackgroundCameraPlugin())')
  }
  if (capabilities.includes('wechat')) {
    lines.push('        bridge.registerPluginInstance(WechatAuthPlugin())')
    lines.push('        bridge.registerPluginInstance(WechatSharePlugin())')
    // 启动时注册 SDK 并认领微信回调，冷启动带来的回调也接得住
    launch.push('        WechatRuntime.shared.start()')
  }
  if (capabilities.includes('inAppPurchase')) {
    lines.push('        bridge.registerPluginInstance(InAppPurchasePlugin())')
    // Apple 要求启动时就监听 Transaction.updates
    launch.push('        InAppPurchaseStore.shared.start()')
  }
  // 通用能力组：插件名与 appshell.config.json 的 capability 一一对应
  const capabilityPlugins = {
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
  for (const [capability, plugin] of Object.entries(capabilityPlugins)) {
    if (capabilities.includes(capability)) lines.push(`        bridge.registerPluginInstance(${plugin}())`)
  }
  // 本地通知：冷启动点击可能早于 bridge 建好，先由进程级代理接住。
  if (capabilities.includes('localNotifications')) launch.push('        LocalNotificationCenter.shared.start()')
  if (capabilities.includes('recording')) {
    lines.push('        bridge.registerPluginInstance(ShellMicrophonePlugin())')
    lines.push('        bridge.registerPluginInstance(NativeRecorderPlugin())')
    lines.push(`        #if DEBUG && targetEnvironment(simulator)
            // 模拟器的 WKWebView 只给测试音源；Debug 模拟器改走 AVAudioEngine 读真实系统麦克风。
            bridge.registerPluginInstance(SimulatorMicrophonePlugin())
            if let file = Bundle.main.url(forResource: "SimulatorMicrophone", withExtension: "js"),
               let script = try? String(contentsOf: file, encoding: .utf8)
            {
                bridge.webView?.configuration.userContentController.addUserScript(
                    WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
                )
            }
        #endif`)
  }
  // 业务扩展（ios.extension.plugins）：通用能力组覆盖不了的业务插件
  for (const name of extensionPlugins) lines.push(`        bridge.registerPluginInstance(${name}())`)
  const configure = []
  if (capabilities.includes('pencilDrawing')) configure.push('        AppShellPluginState.retain(PencilDrawingInteraction.attach(to: webView))')
  return `import Capacitor
import UIKit
import WebKit

// 由 appshell prebuild 生成：只登记 appshell.config.json 启用且 iOS 已实现的能力组。不要手改。
enum AppShellPlugins {
    static func register(on bridge: CAPBridgeProtocol) {
${lines.join('\n') || '        _ = bridge'}
    }

    static func configure(webView: WKWebView) {
${configure.join('\n') || '        _ = webView'}
    }
}

private enum AppShellPluginState {
    private static var retained: [AnyObject] = []
    static func retain(_ value: AnyObject) { retained.append(value) }
}

/// AppDelegate 的系统回调分发给启用的能力组。
enum AppShellHooks {
    /// 这次冷启动的网页目录；nil = 安装包内置的产物。
    static func webRoot() -> URL? {
${webRoot}
    }

    @MainActor
    static func didFinishLaunching(_ application: UIApplication) {
${launch.join('\n') || '        _ = application'}
    }

    static func handleBackgroundSession(_ identifier: String, _ completion: @escaping () -> Void) -> Bool {
${background.join('\n')}
        return false
    }

    static func didRegisterForRemoteNotifications(_ token: Data) {
${registered.join('\n') || '        _ = token'}
    }

    static func didFailToRegisterForRemoteNotifications(_ error: Error) {
${registerFailed.join('\n') || '        _ = error'}
    }
}
`
}

function checkResources(dir) {
  const icon = path.join(dir, 'AppIcon.appiconset', 'Contents.json')
  if (!fs.existsSync(icon)) fail(`ios.resources 缺少 AppIcon.appiconset/Contents.json：${dir}`)
  for (const entry of fs.readdirSync(dir)) {
    if (!['AppIcon.appiconset', 'Splash.imageset'].includes(entry)) {
      fail(`ios.resources 只支持 AppIcon.appiconset 与 Splash.imageset，发现 ${entry}`)
    }
  }
}

/**
 * iOS 工程需要的 UIBackgroundModes：只由能力组与配置显式推导（backgroundCall / audioPlayer 用 audio）。
 * 业务扩展的 infoPlist 里的同名键在 configure.rb 里合并，不经过这里。
 */
export function iosBackgroundModes(config) {
  const has = name => config.capabilities.includes(name)
  return [
    ...(has('recording') && config.ios.backgroundRecording ? ['audio'] : []),
    ...(has('audioPlayer') ? ['audio'] : []),
    ...(has('backgroundCall') ? ['audio'] : []),
    ...(has('backgroundCamera') ? ['voip'] : []),
    ...(has('push') ? ['remote-notification'] : []),
  ]
}

export function prebuildIos(config, env, { allowDirty }) {
  const resources = path.join(config.root, config.ios.resources)
  checkResources(resources)
  const extension = config.ios.extension
  const extensionDir = extension && path.join(config.root, extension.dir)
  if (extension && !fs.existsSync(extensionDir)) fail(`ios.extension.dir 不存在：${extension.dir}`)
  const extensionSources = extension ? fs.readdirSync(extensionDir).filter(name => name.endsWith('.swift')).sort() : []
  for (const item of extension ? [...extension.resources, ...extension.packages.map(p => p.dir)] : []) {
    if (!fs.existsSync(path.join(extensionDir, item))) fail(`ios.extension 里声明的 ${item} 在 ${extension.dir} 下不存在`)
  }
  if (extension && extensionSources.length === 0) fail(`ios.extension.dir 里没有 .swift 源码：${extension.dir}`)
  const { capabilities, skipped } = iosCapabilities(config)
  const layout = iosLayout(capabilities, config.permissions, extensionSources)
  const clash = extensionSources.find(name => layout.sources.indexOf(name) !== layout.sources.lastIndexOf(name))
  if (clash) fail(`ios.extension 的 ${clash} 与外壳源码同名`)
  if (skipped.length) {
    log(`能力组 ${skipped.join(', ')} 没有配置 iOS 部分（wechat.ios 为 null），iOS 包里不包含；Web 端须按插件存在与否降级`)
  }
  const wechat = capabilities.includes('wechat')
  const linking = iosLinking(config, capabilities)
  const web = buildWeb(config, { platform: 'ios', env, appId: config.ios.bundleId, build: config.ios.buildNumber, allowDirty })
  const localizations = readWebLocalizations(web.dir)
  const work = workDir(config, 'ios')
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true })
  linkCapacitor(work)
  copyDir(web.dir, path.join(work, 'www'))
  fs.writeFileSync(path.join(work, 'capacitor.config.json'), JSON.stringify({
    appId: config.ios.bundleId,
    appName: config.app.name,
    webDir: 'www',
    loggingBehavior: 'none',
    server: { hostname: 'localhost', iosScheme: 'capacitor' },
    ios: { contentInset: 'never', preferredContentMode: 'mobile', webContentsDebuggingEnabled: env.name !== 'prod' },
    plugins: { CapacitorHttp: { enabled: config.ios.nativeHttp } },
  }, null, 2) + '\n')

  cap(work, ['add', 'ios', '--packagemanager', 'CocoaPods'])
  const appDir = path.join(work, 'ios', 'App', 'App')
  for (const group of layout.groups) copyDir(path.join(TEMPLATE, 'swift', group), appDir)
  for (const file of layout.permissionSources) {
    fs.copyFileSync(path.join(TEMPLATE, 'swift', 'permissions', file), path.join(appDir, file))
  }
  fs.writeFileSync(path.join(appDir, 'AppShellPermissions.swift'), appShellPermissionsSwift(config.permissions))
  fs.writeFileSync(path.join(appDir, 'AppShellConfig.swift'), appShellConfigSwift(config, env))
  const screenCapture = config.capabilities.includes('screenCapture')
  if (screenCapture) {
    // 主 App 与广播扩展共用一份生成的配置与租约 / 回放源码；扩展目录与 App 目录平级（ios/App/Broadcast）
    const screenConfig = appShellScreenConfigSwift(config)
    fs.writeFileSync(path.join(appDir, 'AppShellScreenConfig.swift'), screenConfig)
    const broadcastDir = path.join(work, 'ios', 'App', 'Broadcast')
    fs.mkdirSync(broadcastDir, { recursive: true })
    for (const name of BROADCAST_SOURCES) fs.copyFileSync(path.join(TEMPLATE, 'broadcast', name), path.join(broadcastDir, name))
    for (const name of BROADCAST_SHARED) fs.copyFileSync(path.join(TEMPLATE, 'swift', 'screenCapture', name), path.join(broadcastDir, name))
    fs.writeFileSync(path.join(broadcastDir, 'AppShellScreenConfig.swift'), screenConfig)
    fs.copyFileSync(path.join(TEMPLATE, 'broadcast', 'Info.plist'), path.join(broadcastDir, 'Info.plist'))
  }
  if (wechat) {
    // 微信 SDK 的隐私清单进 App 目录；Swift Package 与静态链接检查脚本放在工程旁（ios/appshell-packages、ios/appshell-scripts）
    copyDir(path.join(TEMPLATE, 'wechat', 'WechatOpenSDKPrivacy.bundle'), path.join(appDir, 'WechatOpenSDKPrivacy.bundle'))
    copyDir(path.join(TEMPLATE, 'wechat', 'WechatOpenSDK'), path.join(work, 'ios', WECHAT_PACKAGE.dir))
    fs.mkdirSync(path.join(work, 'ios', 'appshell-scripts'), { recursive: true })
    fs.copyFileSync(path.join(TEMPLATE, 'wechat', 'check-wechat-bundle.py'), path.join(work, 'ios', 'appshell-scripts', 'check-wechat-bundle.py'))
  }
  for (const name of extensionSources) fs.copyFileSync(path.join(extensionDir, name), path.join(appDir, name))
  if (extension) {
    // 资源放进 App 目录；整个扩展目录另拷一份到 ios/extension（Swift Package、构建脚本从那里取，见 APPSHELL_EXTENSION_DIR）
    for (const name of extension.resources) copyDir(path.join(extensionDir, name), path.join(appDir, name))
    copyDir(extensionDir, path.join(work, 'ios', 'extension'))
  }
  fs.writeFileSync(path.join(appDir, 'AppShellPlugins.swift'), appShellPluginsSwift(capabilities, extension ? extension.plugins : []))
  for (const entry of fs.readdirSync(resources)) {
    const target = path.join(appDir, 'Assets.xcassets', entry)
    fs.rmSync(target, { recursive: true, force: true })
    copyDir(path.join(resources, entry), target)
  }
  // Web 产物声明的语言与 ios.localizations 合并；空列表传 null，configure.rb 不写空的 CFBundleLocalizations。
  const shellLocalizations = mergeIosLocalizations(config.ios.localizations, localizations)
  const shell = {
    schemaVersion: 1,
    applicationId: config.ios.bundleId,
    appName: config.app.name,
    versionName: config.ios.version,
    versionCode: config.ios.buildNumber,
    environment: env.name,
    capabilities,
    ios: {
      sources: layout.sources,
      resources: layout.resources,
      deploymentTarget: config.ios.deploymentTarget,
      deviceFamily: config.ios.deviceFamily,
      backgroundModes: iosBackgroundModes(config),
      requiresFullScreen: config.ios.requiresFullScreen ?? null,
      localizations: shellLocalizations,
      keyboardScrollLock: config.ios.keyboardScrollLock ?? false,
      apsEnvironment: config.capabilities.includes('push') ? config.push.ios.environment : null,
      teamId: config.ios.teamId,
      systemCapabilities: [...new Set([...linking.systemCapabilities, ...(extension ? extension.systemCapabilities : [])])],
      // URL types / 查询白名单 / 关联域名：由 ios.urlSchemes、ios.associatedDomains 与 wechat 推导
      linking: { urlTypes: linking.urlTypes, queriesSchemes: linking.queriesSchemes, associatedDomains: linking.associatedDomains },
      // 微信 SDK：本地 Swift Package、-ObjC（SDK 里的 Objective-C 分类）、归档时去掉 Xcode 多嵌入的空壳 framework
      wechat: wechat ? {
        package: WECHAT_PACKAGE,
        linkerFlags: ['-ObjC'],
        buildScript: {
          name: 'AppShell: validate WeChat static SDK',
          script: 'if [ "$ACTION" = "install" ]; then stub_mode=--remove-static-stub; else stub_mode=--allow-static-stub; fi\n'
            + 'python3 "$SRCROOT/../appshell-scripts/check-wechat-bundle.py" "$TARGET_BUILD_DIR/$WRAPPER_NAME" "$stub_mode" "$BUILT_PRODUCTS_DIR/WechatOpenSDK.framework/WechatOpenSDK"',
        },
      } : null,
      extension: extension ? {
        resources: extension.resources, packages: extension.packages, infoPlist: extension.infoPlist,
        entitlements: extension.entitlements, linkerFlags: extension.linkerFlags, buildScripts: extension.buildScripts,
      } : null,
      usageDescriptions: config.ios.usageDescriptions,
      // 广播上传扩展：独立 target，经 App Group 与主 App 交换租约与回放分段
      broadcast: screenCapture ? {
        ...broadcastIdentity(config),
        name: config.screenCapture.broadcastName,
        sources: [...BROADCAST_SOURCES, ...BROADCAST_SHARED, 'AppShellScreenConfig.swift'],
        package: HAISHINKIT,
      } : null,
    },
  }
  const shellFile = path.join(work, 'ios', 'appshell.json')
  fs.writeFileSync(shellFile, JSON.stringify(shell, null, 2) + '\n')
  const ruby = xcodeprojRuby()
  run(ruby.command, [path.join(TEMPLATE, 'configure.rb'), path.join(work, 'ios'), shellFile], { env: ruby.env })
  cap(work, ['sync', 'ios'])
  // 再配置一遍：pod install 会追加自己的构建阶段，构建脚本（微信 SDK 检查、业务扩展的）要排到它们之后（脚本本身幂等）
  if (wechat || (extension && extension.buildScripts.length)) run(ruby.command, [path.join(TEMPLATE, 'configure.rb'), path.join(work, 'ios'), shellFile], { env: ruby.env })
  const embedded = path.join(appDir, 'public', MANIFEST_FILE)
  if (!fs.existsSync(embedded)) fail(`cap sync 之后 ${embedded} 不存在`)
  log(`iOS 工程已生成：${path.join(work, 'ios')}（${config.ios.bundleId} ${config.ios.version} (${config.ios.buildNumber}) / ${env.name}）`)
  return { work, ios: path.join(work, 'ios'), web }
}

/**
 * App Store Connect API 密钥（只从环境变量来，三个要么都给要么都不给）：
 *   APPSHELL_ASC_KEY_PATH   .p8 文件路径
 *   APPSHELL_ASC_KEY_ID     密钥 ID
 *   APPSHELL_ASC_ISSUER_ID  Issuer ID
 * 给了：xcodebuild 用它自动管理证书与描述文件（打包机不用登录 Xcode 账号），上传 TestFlight 也用它。
 * 没给：签名用本机 Xcode 已登录的账号；上传 TestFlight 会报错。
 */
export function ascKeyFromEnv(env = process.env) {
  const key = { path: env.APPSHELL_ASC_KEY_PATH, id: env.APPSHELL_ASC_KEY_ID, issuer: env.APPSHELL_ASC_ISSUER_ID }
  const given = Object.values(key).filter(Boolean).length
  if (given === 0) return null
  if (given !== 3) fail('APPSHELL_ASC_KEY_PATH / APPSHELL_ASC_KEY_ID / APPSHELL_ASC_ISSUER_ID 要么都给，要么都不给')
  let stat
  try { stat = fs.statSync(key.path, { throwIfNoEntry: false }) } catch { /* suppress path details */ }
  if (!stat?.isFile()) fail('APPSHELL_ASC_KEY_PATH 必须指向已存在的普通文件')
  return { ...key, path: path.resolve(key.path) }
}

function xcodeAuthArgs(key) {
  return key ? ['-authenticationKeyPath', key.path, '-authenticationKeyID', key.id, '-authenticationKeyIssuerID', key.issuer] : []
}

// These tools can print the authenticated command line and credentials in their output.
function runAuthenticated(command, args, { cwd, label }) {
  let status
  try {
    status = spawnSync(command, args, { cwd, stdio: 'ignore' }).status
  } catch {
    fail(`${label} 无法启动（认证详情已隐藏）`)
  }
  if (status !== 0) fail(`${label} 失败（认证详情已隐藏）`)
}

/** 把 release IPA 传到 App Store Connect（TestFlight）。处理完成后在 TestFlight 里对内部测试员可见。 */
export function uploadTestFlight(ipa, key = ascKeyFromEnv()) {
  if (!key) fail('上传 TestFlight 需要 App Store Connect API 密钥：设置 APPSHELL_ASC_KEY_PATH / APPSHELL_ASC_KEY_ID / APPSHELL_ASC_ISSUER_ID')
  runAuthenticated('xcrun', ['altool', '--upload-package', ipa, '--type', 'ios',
    '--api-key', key.id, '--api-issuer', key.issuer, '--p8-file-path', key.path], { label: 'TestFlight 上传（altool）' })
  log(`已上传到 App Store Connect：${path.basename(ipa)}（处理完成后出现在 TestFlight）`)
}

export function buildIos(config, env, { type, allowDirty, simulator }) {
  if (!['debug', 'release'].includes(type)) fail('--type 只能是 debug 或 release')
  if (type === 'release' && allowDirty) fail('release 包不允许 --allow-dirty')
  if (simulator && type !== 'debug') fail('模拟器包只出 debug')
  if (!simulator && !config.ios.teamId) fail('真机包需要 ios.teamId')
  const key = simulator ? null : ascKeyFromEnv()
  const { ios, web } = prebuildIos(config, env, { allowDirty })
  const workspace = path.join(ios, 'App', 'App.xcworkspace')
  const derived = path.join(ios, 'build', 'derived')
  if (simulator) {
    run('xcodebuild', ['build', '-workspace', workspace, '-scheme', 'App', '-configuration', 'Debug',
      '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derived,
      // 模拟器包也要本机临时签名：不签名就没有 application-identifier，系统的后台传输服务、
      // 推送等守护进程会拒绝这个 App（后台 URLSession 报 remote session is unavailable）。
      'CODE_SIGN_IDENTITY=-', 'CODE_SIGN_STYLE=Manual', 'DEVELOPMENT_TEAM=', 'PROVISIONING_PROFILE_SPECIFIER='], { cwd: ios })
    const app = path.join(derived, 'Build', 'Products', 'Debug-iphonesimulator', 'App.app')
    const target = path.join(outDir(config), artifactName(config, 'ios-simulator', config.ios.version, env.name, '.app.zip'))
    fs.rmSync(target, { force: true })
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, target])
    const sha = writeSha256(target)
    log(`模拟器包：${target}\n安装：xcrun simctl install booted ${app}`)
    return { file: target, app, sha256: sha, web }
  }
  const auth = ['-allowProvisioningUpdates', ...xcodeAuthArgs(key)]
  const xcode = (args, label) => key
    ? runAuthenticated('xcodebuild', args, { cwd: ios, label })
    : run('xcodebuild', args, { cwd: ios })
  const archive = path.join(ios, 'build', 'App.xcarchive')
  xcode(['archive', '-workspace', workspace, '-scheme', 'App',
    '-configuration', type === 'release' ? 'Release' : 'Debug', '-destination', 'generic/platform=iOS',
    '-archivePath', archive, '-derivedDataPath', derived, ...auth], 'xcodebuild archive')
  const exportOptions = path.join(ios, 'build', 'ExportOptions.plist')
  fs.writeFileSync(exportOptions, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>${type === 'release' ? 'app-store-connect' : 'debugging'}</string>
  <key>teamID</key><string>${config.ios.teamId}</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
`)
  const exported = path.join(ios, 'build', 'export')
  xcode(['-exportArchive', '-archivePath', archive, '-exportOptionsPlist', exportOptions,
    '-exportPath', exported, ...auth], 'xcodebuild -exportArchive')
  const ipa = fs.readdirSync(exported).find(name => name.endsWith('.ipa'))
  if (!ipa) fail(`导出完成但 ${exported} 里没有 ipa`)
  const target = path.join(outDir(config), artifactName(config, 'ios', config.ios.version, env.name, `-${type}.ipa`))
  fs.copyFileSync(path.join(exported, ipa), target)
  const sha = writeSha256(target)
  log(`IPA：${target}\nSHA-256：${sha}`)
  return { file: target, sha256: sha, web }
}
