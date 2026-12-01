// 桌面端（Electron）：模板 + 同源网页版构建 → .appshell/desktop，electron-builder 出 dmg / exe / AppImage。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

import { buildWeb, sourceState } from './web.mjs'
import { ascKeyFromEnv } from './ios.mjs'
import { IOS_USAGE_KEYS } from './config.mjs'
import { TEMPLATES, fail, log, run, copyDir, workDir, outDir, artifactName, writeSha256 } from './util.mjs'

const TEMPLATE = path.join(TEMPLATES, 'desktop')
// 外壳钉死的 Electron 版本：electron-builder 按它下载对应平台的运行时（不装 electron 这个 npm 包，
// 那个包的安装脚本会去 GitHub 下载开发用的二进制，与打包无关）。
export const ELECTRON_VERSION = '45.2.3'
const require = createRequire(import.meta.url)

/** macOS 的权限说明文字复用 iOS 那份（同一个产品对用户说同样的话）。 */
export function macUsageDescriptions(config) {
  const out = {}
  for (const name of ['microphone', 'camera']) {
    if (config.permissions.includes(name)) out[IOS_USAGE_KEYS[name]] = config.ios.usageDescriptions[IOS_USAGE_KEYS[name]]
  }
  // desktop.mac.usageDescriptions：桌面专有的说明（系统声音等），同名时以它为准
  return { ...out, ...config.desktop.mac.usageDescriptions }
}

export const DESKTOP_CAPABILITIES = [
  'recording', 'backgroundUpload', 'hotUpdate', 'windows', 'system', 'screenCapture', 'workspace', 'textExtract', 'systemAudio',
  // 通用能力组 v1：桌面实现 9 个（barcodeScanner / audioPlayer / geolocation / haptics 桌面不做）
  'clipboard', 'localNotifications', 'secureStorage', 'network', 'biometrics', 'imagePicker', 'screen', 'privacyScreen', 'fileSaver',
]

/** 系统声音采集随包的 audiotee（Core Audio process tap，macOS 14.2+，通用二进制）：外壳自己的依赖，不要业务仓库提供。 */
export function audioteeBinary() {
  // audiotee 的 exports 没开放 package.json，从入口文件（dist/index.js）倒推包目录
  return path.join(path.dirname(require.resolve('audiotee')), '..', 'bin', 'audiotee')
}

/** Linux 可执行文件与 .desktop 名：小写、只含字母数字与 -。 */
export function linuxExecutableName(config) {
  return config.app.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app'
}

/** systemAudio 只有 macOS（audiotee）与 Windows（loopback）实现；Linux 包不带它，Web 端按能力缺失降级。 */
export function desktopCapabilities(config, os = process.platform) {
  return config.capabilities.filter(name => DESKTOP_CAPABILITIES.includes(name) && !(os === 'linux' && name === 'systemAudio'))
}

export function desktopShellJson(config, env, { debug, os = process.platform }) {
  const desktop = config.desktop
  return {
    schemaVersion: 1,
    appName: config.app.name,
    appId: desktop.appId,
    environment: env.name,
    apiPath: desktop.apiPath,
    apiTarget: env.desktop.apiTarget,
    publicOrigin: env.desktop.publicOrigin,
    appVersion: desktop.version,
    // 业务扩展（desktop.extension）是否随包：主进程据此加载 extension/main.js
    extension: desktop.extension !== null,
    scheme: desktop.scheme,
    window: desktop.window,
    // 主窗口加载前的底色（避免白屏 / 黑屏闪一下），与启动画面同色
    backgroundColor: config.theme.startupBackground,
    // 正式包是否保留开发者工具与「重新加载」菜单（Debug 包总是保留）
    devTools: debug || env.desktop.devTools,
    // 托盘图标（能力组 system）：true = 工程里有 tray.png（Windows）与 trayTemplate.png（macOS 模板图）
    trayIcons: desktop.tray !== null,
    legacySitePortFile: desktop.legacySitePortFile,
    installReceipt: desktop.installReceipt,
    permissions: config.permissions,
    // 桌面端实现的能力组；wechat / push 尚未在桌面实现。
    capabilities: desktopCapabilities(config, os),
    hotUpdate: config.capabilities.includes('hotUpdate') ? desktop.hotUpdate : null,
    // 本地工作区：直传主机白名单、默认排除规则与旧记录迁移（docs/capabilities-v2.md §3.5）
    workspace: config.capabilities.includes('workspace') ? config.workspace : null,
    // RecordingLocalFile 的默认保存目录（相对「文稿」）
    recordingDirectory: config.capabilities.includes('recording') ? desktop.recordingDirectory : null,
    debug,
  }
}

/**
 * 签名身份只从环境变量来（证书在打包机上，不进配置文件）：
 *   APPSHELL_MAC_IDENTITY   macOS Developer ID 证书名（不带 "Developer ID Application:" 前缀）。同时给了
 *                           APPSHELL_ASC_KEY_PATH / _ID / _ISSUER_ID（与 iOS 同一组）就顺带公证；只签名不公证的包首次打开仍会被拦
 *   APPSHELL_MAC_KEYCHAIN   可选：证书所在的钥匙串文件（打包专用钥匙串），不给就用默认搜索列表
 *   APPSHELL_WIN_CERT_SHA1  Windows 证书存储里代码签名证书的 SHA-1 指纹（如 DigiCert KeyLocker certsync 后的证书）
 * 都没给就不签：mac 包补 ad-hoc 签名，首次打开要右键「打开」。
 */
export function signingFromEnv(env = process.env) {
  return {
    ...(env.APPSHELL_MAC_IDENTITY ? { macIdentity: env.APPSHELL_MAC_IDENTITY } : {}),
    ...(env.APPSHELL_WIN_CERT_SHA1 ? { winCertSha1: env.APPSHELL_WIN_CERT_SHA1.trim() } : {}),
  }
}

/**
 * electron-builder 认 APPLE_API_KEY 这组变量做公证；从 App Store Connect 密钥映射过去。
 * 已经显式给了 electron-builder 公证变量时不覆盖。
 */
export function notarizeEnv(env = process.env) {
  if (env.APPLE_API_KEY) return {}
  const key = ascKeyFromEnv(env)
  if (!key) {
    log('没有给 App Store Connect 密钥（APPSHELL_ASC_KEY_*），mac 包只签名不公证')
    return {}
  }
  return { APPLE_API_KEY: key.path, APPLE_API_KEY_ID: key.id, APPLE_API_ISSUER: key.issuer }
}

/**
 * 正式包关掉调试入口：否则本机任何进程都能用 --inspect / ELECTRON_RUN_AS_NODE / NODE_OPTIONS 在主进程里跑代码，
 * 借用 App 的麦克风、屏幕录制授权。Debug 包保留（自动化验证要用）。
 * 不走 electron-builder 的 electronFuses：它补 ad-hoc 签名时按路径里第一个 ".app" 截断，生成目录 .appshell 正好踩中；
 * 改由 afterPack 在补签名之前翻转（build/fuses.json）。Cookie 加密、asar 完整性校验先不开：前者让 ad-hoc 签名的包
 * 每次升级都弹钥匙串，后者在 Windows 上还没验证过。
 */
export const RELEASE_FUSES = {
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  onlyLoadAppFromAsar: true,
}

// Default download mirrors (mainland China cannot reliably reach GitHub releases). The user's own
// settings win: @electron/get reads ELECTRON_MIRROR (and npm_config_electron_mirror …) before the
// electronDownload.mirror option, and ELECTRON_BUILDER_BINARIES_MIRROR is only injected when unset.
export const DEFAULT_ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
export const DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
const BINARIES_MIRROR_ENV = ['ELECTRON_BUILDER_BINARIES_MIRROR', 'NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR',
  'npm_config_electron_builder_binaries_mirror', 'npm_package_config_electron_builder_binaries_mirror']

/** Extra env for electron-builder: the binaries mirror default, only when the user set none. */
export function mirrorEnv(env = process.env) {
  return BINARIES_MIRROR_ENV.some(key => env[key]) ? {} : { ELECTRON_BUILDER_BINARIES_MIRROR: DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR }
}

/**
 * 只把目标系统用得上的签名身份交给 electron-builder：builderConfig 见到任一证书就设 forceCodeSigning，
 * 只配了 mac 证书的机器出 Windows 包（或反之）不该因此失败。
 */
export function signingForOs(signing, os) {
  const out = { ...signing }
  if (os === 'darwin') delete out.winCertSha1
  else if (os === 'win32') delete out.macIdentity
  return out
}

export function builderConfig(config, { debug, targets, signing = {}, os = process.platform }) {
  const name = config.app.name.replace(/[^A-Za-z0-9]+/g, '')
  if (signing.winCertSha1 !== undefined && !/^[a-f\d]{40}$/i.test(signing.winCertSha1)) {
    fail('APPSHELL_WIN_CERT_SHA1 必须是代码签名证书的 40 位 SHA-1 指纹')
  }
  return {
    appId: config.desktop.appId,
    productName: config.app.name,
    electronVersion: ELECTRON_VERSION,
    electronDownload: { mirror: DEFAULT_ELECTRON_MIRROR },
    directories: { output: 'release', buildResources: 'build' },
    files: ['main.js', 'preload.js', 'lib/**', 'appshell.json', 'package.json', 'tray.png', 'trayTemplate.png', 'trayTemplate@2x.png',
      ...(desktopCapabilities(config, os).includes('systemAudio') ? ['bin/**'] : []),
      ...(config.desktop.extension ? ['extension/**'] : [])],
    extraResources: [{ from: 'web', to: 'web' }],
    asar: true,
    ...asarUnpackOf(config),
    npmRebuild: false,
    // 写各语言的权限弹窗文案，并在没有签名证书时补 ad-hoc 签名（Apple Silicon 上完全没签名的包起不来）
    afterPack: 'build/after-pack.cjs',
    ...(config.desktop.scheme ? { protocols: [{ name: config.app.name, schemes: [config.desktop.scheme] }] } : {}),
    mac: {
      category: 'public.app-category.productivity',
      icon: 'build/icon.png',
      target: targets.mac,
      hardenedRuntime: true,
      entitlements: 'build/entitlements.mac.plist',
      entitlementsInherit: 'build/entitlements.mac.plist',
      // 没有给 APPSHELL_MAC_IDENTITY 时不签名（afterPack 补 ad-hoc）：首次打开要右键「打开」一次。
      identity: signing.macIdentity ?? null,
      ...(signing.macIdentity ? { notarize: true } : {}),
      extendInfo: macUsageDescriptions(config),
      signIgnore: ['Contents/Resources/web/'],
    },
    dmg: { artifactName: `${name}-\${version}-\${arch}.dmg` },
    win: {
      icon: 'build/icon.png',
      target: targets.win,
      ...(signing.winCertSha1 ? {
        signtoolOptions: {
          certificateSha1: signing.winCertSha1,
          signingHashAlgorithms: ['sha256'],
          rfc3161TimeStampServer: 'http://timestamp.digicert.com',
        },
      } : {}),
    },
    // Linux 发 AppImage：单文件、免 root，用户下载后加可执行权限即可运行（不签名，可用 SHA-256 校验）
    ...(targets.linux ? {
      // syncDesktopName：窗口的 WM_CLASS 与 .desktop 文件同名，桌面环境才能把运行中的窗口归到这个图标
      linux: { icon: 'build/icon.png', category: 'Office', target: targets.linux, executableName: linuxExecutableName(config), syncDesktopName: true },
      appImage: { artifactName: `${name}-\${version}-\${arch}.AppImage` },
    } : {}),
    // 给了证书就必须签成：签名失败不能悄悄出一个未签名的包
    ...(signing.macIdentity || signing.winCertSha1 ? { forceCodeSigning: true } : {}),
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      artifactName: `${name}-Setup-\${version}.exe`,
    },
    ...(debug ? {} : { compression: 'normal' }),
  }
}

/** 要被执行的二进制不能进 asar：外壳自带的（bin/，systemAudio）与业务扩展声明的。 */
function asarUnpackOf(config) {
  const globs = [
    ...(config.capabilities.includes('systemAudio') ? ['bin/**'] : []),
    ...(config.desktop.extension ? config.desktop.extension.asarUnpack.map(glob => `extension/${glob}`) : []),
  ]
  return globs.length ? { asarUnpack: globs } : {}
}

/** 业务扩展的预加载脚本只在主窗口里跑：拼在外壳预加载后面，沙箱预加载只能是单个文件。 */
export function withExtensionPreload(shellPreload, extensionPreload) {
  return `${shellPreload}
// ─── 业务扩展预加载（desktop.extension，只在主窗口）────────────────
;(function () {
  if (!process.argv.includes('--appshell-window-id=main')) return
${extensionPreload}
})()
`
}

/** 构建业务扩展并放进工程的 extension/；返回是否带预加载脚本。 */
function buildExtension(config, env, work, { debug }) {
  const ext = config.desktop.extension
  const [command, ...args] = ext.command
  run(command, args, {
    cwd: config.root,
    env: {
      ...process.env, ...env.desktop.buildEnv,
      APPSHELL_PLATFORM: 'desktop', APPSHELL_ENV: env.name, APPSHELL_DEBUG: debug ? '1' : '0',
      APPSHELL_ELECTRON_VERSION: ELECTRON_VERSION,
    },
  })
  const dir = path.join(config.root, ext.dir)
  if (!fs.existsSync(path.join(dir, 'main.js'))) fail(`desktop.extension.command 跑完后 ${ext.dir}/main.js 不存在`)
  copyDir(dir, path.join(work, 'extension'))
  const preload = path.join(work, 'extension', 'preload.js')
  if (fs.existsSync(preload)) {
    const shell = path.join(work, 'preload.js')
    fs.writeFileSync(shell, withExtensionPreload(fs.readFileSync(shell, 'utf8'), fs.readFileSync(preload, 'utf8')))
    fs.rmSync(preload)
  }
  log(`业务扩展已并入：${ext.dir}`)
}

/** desktop.resources 下要用到的文件：应用图标，以及配置了 desktop.tray 时的托盘图标（macOS 模板图要带 @2x）。 */
export function desktopResourceFiles(desktop) {
  const files = { icon: 'icon.png' }
  if (desktop.tray) {
    const template = desktop.tray.macTemplateIcon
    Object.assign(files, { tray: desktop.tray.icon, trayTemplate: template, trayTemplate2x: template.replace(/\.png$/, '@2x.png') })
  }
  return files
}

function checkResources(dir, desktop) {
  for (const name of Object.values(desktopResourceFiles(desktop))) {
    if (!fs.existsSync(path.join(dir, name))) fail(`desktop.resources 缺少 ${name}：${dir}`)
  }
}

export function prebuildDesktop(config, env, { allowDirty, debug, os = process.platform }) {
  if (!config.desktop) fail('appshell.config.json 没有配置 desktop')
  const resources = path.join(config.root, config.desktop.resources)
  checkResources(resources, config.desktop)
  const unsupported = config.capabilities.filter(name => !DESKTOP_CAPABILITIES.includes(name))
  if (unsupported.length) log(`桌面端尚未实现能力组 ${unsupported.join(', ')}，生成的包里不包含；Web 端须按插件存在与否降级`)
  if (os === 'linux' && config.capabilities.includes('systemAudio')) log('Linux 桌面包没有 systemAudio（系统声音采集只有 macOS / Windows 实现），生成的包里不包含；Web 端须按插件存在与否降级')
  const web = buildWeb(config, {
    platform: 'desktop', env, appId: config.desktop.appId, build: 0, allowDirty,
    web: config.desktop.web, buildEnv: env.desktop.buildEnv,
  })
  const work = workDir(config, 'desktop')
  fs.rmSync(work, { recursive: true, force: true })
  copyDir(TEMPLATE, work)
  copyDir(web.dir, path.join(work, 'web'))
  if (config.desktop.extension) {
    buildExtension(config, env, work, { debug })
    const after = sourceState(config.root)
    if (!web.manifest.sourceDirty && after.dirty) fail('扩展构建改动了工作区（desktop.extension.dir 要加进 .gitignore）')
  }
  fs.writeFileSync(path.join(work, 'build', 'usage-locales.json'),
    JSON.stringify(config.desktop.mac.localizedUsageDescriptions, null, 2) + '\n')
  fs.writeFileSync(path.join(work, 'build', 'fuses.json'), JSON.stringify(debug ? null : RELEASE_FUSES, null, 2) + '\n')
  fs.copyFileSync(path.join(resources, 'icon.png'), path.join(work, 'build', 'icon.png'))
  // 托盘图标（能力组 system）：主进程运行时读，所以要打进 app 包里。没配 desktop.tray 时用应用图标缩小
  const files = desktopResourceFiles(config.desktop)
  fs.copyFileSync(path.join(resources, files.tray ?? files.icon), path.join(work, 'tray.png'))
  if (files.trayTemplate) {
    fs.copyFileSync(path.join(resources, files.trayTemplate), path.join(work, 'trayTemplate.png'))
    fs.copyFileSync(path.join(resources, files.trayTemplate2x), path.join(work, 'trayTemplate@2x.png'))
  }
  if (desktopCapabilities(config, os).includes('systemAudio')) {
    fs.mkdirSync(path.join(work, 'bin'), { recursive: true })
    fs.copyFileSync(audioteeBinary(), path.join(work, 'bin', 'audiotee'))
    fs.chmodSync(path.join(work, 'bin', 'audiotee'), 0o755)
  }
  fs.writeFileSync(path.join(work, 'appshell.json'), JSON.stringify(desktopShellJson(config, env, { debug, os }), null, 2) + '\n')
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({
    name: config.desktop.appId.split('.').pop(),
    productName: config.app.name,
    version: config.desktop.version,
    description: `${config.app.name}（appshell 生成）`,
    author: config.app.name,
    main: 'main.js',
    desktopName: `${linuxExecutableName(config)}.desktop`,
    private: true,
  }, null, 2) + '\n')
  log(`桌面工程已生成：${work}（${config.desktop.appId} ${config.desktop.version} / ${env.name} → ${env.desktop.apiTarget}）`)
  return { work, web }
}

const BUILDER_FLAG = { darwin: '--mac', win32: '--win', linux: '--linux' }
const OUT_PREFIX = { darwin: 'mac', win32: 'win', linux: 'linux' }

/** --os 默认当前系统；debug 只出当前架构的免安装目录，release 出安装包（mac 两种架构；Linux x64 AppImage）。 */
export function buildDesktop(config, env, { type, allowDirty, os = process.platform }) {
  if (!['debug', 'release'].includes(type)) fail('--type 只能是 debug 或 release')
  if (type === 'release' && allowDirty) fail('release 包不允许 --allow-dirty')
  if (!BUILDER_FLAG[os]) fail('桌面端只支持 macOS（darwin）、Windows（win32）与 Linux（linux）')
  const debug = type === 'debug'
  const { work, web } = prebuildDesktop(config, env, { allowDirty, debug, os })
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const targets = {
    mac: debug ? [{ target: 'dir', arch: [arch] }] : [{ target: 'dmg', arch: ['arm64', 'x64'] }],
    win: debug ? [{ target: 'dir', arch: ['x64'] }] : [{ target: 'nsis', arch: ['x64'] }],
    linux: debug ? [{ target: 'dir', arch: ['x64'] }] : [{ target: 'AppImage', arch: ['x64'] }],
  }
  const builderFile = path.join(work, 'electron-builder.json')
  const signing = debug || os === 'linux' ? {} : signingForOs(signingFromEnv(), os)
  const macKeychain = signing.macIdentity && process.env.APPSHELL_MAC_KEYCHAIN
  fs.writeFileSync(builderFile, JSON.stringify(builderConfig(config, { debug, targets, signing, os }), null, 2) + '\n')
  const cli = path.join(path.dirname(require.resolve('electron-builder/package.json')), 'cli.js')
  const baseEnv = process.env
  const notarize = signing.macIdentity ? notarizeEnv(process.env) : null
  run(process.execPath, [cli, '--config', builderFile, '--projectDir', work, BUILDER_FLAG[os], '--publish', 'never'], {
    cwd: work,
    // 没指定签名证书时不去钥匙串里自动找（会挑到不相干的证书）。
    env: { ...baseEnv, ...mirrorEnv(baseEnv), ...(signing.macIdentity ? notarize : { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }),
      ...(macKeychain ? { CSC_KEYCHAIN: macKeychain } : {}),
      // electron-builder also accepts certificates from its own ambient variables.
      ...(debug ? { CSC_LINK: '', WIN_CSC_LINK: '' } : {}) },
  })
  const release = path.join(work, 'release')
  const out = outDir(config)
  const artifacts = []
  if (debug) {
    const dir = fs.readdirSync(release).find(name => /^(mac|win|linux)/.test(name) && fs.statSync(path.join(release, name)).isDirectory())
    if (!dir) fail(`electron-builder 完成但 ${release} 里没有免安装目录`)
    const app = path.join(release, dir, os === 'darwin' ? `${config.app.name}.app` : '')
    log(`桌面调试包：${app}`)
    return { app, web }
  }
  for (const name of fs.readdirSync(release)) {
    if (!/\.(dmg|exe|AppImage)$/.test(name)) continue
    const archOf = /arm64/.test(name) ? 'arm64' : 'x64'
    const target = path.join(out, artifactName(config, `desktop-${OUT_PREFIX[os]}-${archOf}`,
      config.desktop.version, env.name, path.extname(name)))
    fs.copyFileSync(path.join(release, name), target)
    artifacts.push({ file: target, sha256: writeSha256(target), arch: archOf, format: path.extname(name).slice(1).toLowerCase() })
    log(`安装包：${target}`)
  }
  if (artifacts.length === 0) fail(`electron-builder 完成但 ${release} 里没有安装包`)
  return { artifacts, web }
}
