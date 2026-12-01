'use strict'
// appshell 桌面端主进程（由 appshell prebuild desktop 生成工程，不要手改；改 appshell.config.json）。
// 装配顺序：配置 → 单实例与深链 → 本地站点 → 插件 → 主窗口。

const path = require('node:path')
const fs = require('node:fs')
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron')
const { startLocalSite, NONCE_COOKIE } = require('./lib/site')
const { createRecorder } = require('./lib/recorder')
const { createRecordingFiles, registerRecordingFiles } = require('./lib/recordingfiles')
const { createSystemAudio, registerLoopbackDisplayMedia } = require('./lib/systemaudio')
const { createUploader } = require('./lib/upload')
const { registerPermissions } = require('./lib/permissions')
const { startWebBundleUpdater } = require('./lib/webbundle')
const { createWindowManager } = require('./lib/windows')
const { createSystemShell } = require('./lib/system')
const { createScreenCapture } = require('./lib/screen')
const { menuTemplate } = require('./lib/menu')
const { adoptLegacySitePort, resetSessionIfEnvironmentChanged } = require('./lib/upgrade')
const { createWorkspace } = require('./lib/workspace')
// 通用能力组 v1（桌面已实现的部分）
const { createClipboard } = require('./lib/clipboard')
const { createLocalNotifications } = require('./lib/localnotifications')
const { createSecureStorage } = require('./lib/securestorage')
const { createNetwork } = require('./lib/network')
const { createBiometrics } = require('./lib/biometrics')
const { createImagePicker } = require('./lib/imagepicker')
const { createScreenControl } = require('./lib/screencontrol')
const { createPrivacyScreen } = require('./lib/privacyscreen')
const { createFileSaver } = require('./lib/filesaver')

const shellConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'appshell.json'), 'utf8'))
const WEB_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, 'web')
/** 开发者工具与「重新加载」菜单：Debug 包，或该环境的 desktop.devTools 打开了。 */
const DEV_TOOLS = shellConfig.devTools

app.setName(shellConfig.appName)
if (shellConfig.debug) {
  // 只在 Debug 包里：自动化验证用的调试端口与假媒体设备（不需要系统麦克风授权）。
  if (process.env.APPSHELL_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.APPSHELL_DEBUG_PORT)
  // 测试时与同名的正式安装分开数据目录：不同 Electron 版本共用一份浏览器数据可能互相升级坏。
  if (process.env.APPSHELL_USER_DATA) app.setPath('userData', process.env.APPSHELL_USER_DATA)
  if (process.env.APPSHELL_FAKE_MEDIA === '1') {
    app.commandLine.appendSwitch('use-fake-device-for-media-stream')
    app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
  }
}

/**
 * 业务扩展（desktop.extension）：通用能力组覆盖不了的原生代码。模块导出（都可选）：
 *   beforeReady(base)            同步，app ready 之前（registerSchemesAsPrivileged、提前挂 open-url 等）
 *   ready(base)                  app ready 之后、本地站点启动之前（要在页面加载前清会话数据等）
 *   setup(context) → hooks       外壳插件注册完、主窗口创建之前；返回
 *     { windowOptions?(options) → options, mainWindowCreated?(window) }
 * 见 docs/desktop-extension.md。
 */
const extension = shellConfig.extension ? loadExtension() : null
let extensionHooks = null

function loadExtension() {
  const loaded = require('./extension/main.js')
  return loaded && loaded.default ? loaded.default : loaded
}

/** 给扩展的基础上下文；setup 时再补上站点地址与主窗口相关的方法。 */
const extensionBase = {
  electron: require('electron'),
  shellConfig,
  extensionDir: path.join(__dirname, 'extension'),
}

let mainWindow = null
let siteOrigin = null
/** 能力组 windows：辅助窗口管理器（没开这个能力组时为 null）。 */
let windowManager = null
/** 能力组 system：托盘 / 主窗口控制 / 退出确认（没开时为 null）。 */
let systemShell = null
/** 能力组 workspace（含 textExtract）：用户选定文件夹上的文件原语与脚本（没开时为 null）。 */
let workspace = null
let quitting = false
const pendingUrls = []
/** 网页给的应用菜单文字（SystemShell.setMenuLabels）；没给之前用 role 自带的系统语言文字。 */
let menuLabels = {}

/**
 * 给页面的同步运行信息（预加载放到 window.appshell.info）：沙箱预加载拿不到 app 与 node:os，从这里经 argv 传过去。
 * 公网站点地址给分享链接、OAuth 回调用——页面自己的 origin 是本地站点，发出去没人打得开。
 */
const runtimeInfo = {
  appVersion: app.getVersion(),
  environment: shellConfig.environment,
  publicOrigin: shellConfig.publicOrigin,
  arch: process.arch,
  osVersion: require('node:os').release(),
  systemVersion: process.getSystemVersion(),
}
const shellArgs = [
  `--appshell-capabilities=${shellConfig.capabilities.join(',')}`,
  `--appshell-info=${encodeURIComponent(JSON.stringify(runtimeInfo))}`,
]

function isSameOrigin(url, origin) {
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

/** 发起调用的窗口：主窗口是 'main'，辅助窗口是它的 id；都不是返回 null。 */
function windowIdOf(contents) {
  if (mainWindow !== null && contents === mainWindow.webContents) return 'main'
  return windowManager ? windowManager.idOf(contents) : null
}

function isTrusted(contents) {
  return windowIdOf(contents) !== null && siteOrigin !== null && isSameOrigin(contents.getURL(), siteOrigin)
}

/**
 * 插件 IPC 只收本应用窗口（主窗口或已登记的辅助窗口）主框架、且页面仍在自己源上的调用：
 * 页面被导航到站外后同一个 webContents 不再可信。处理函数拿到 { windowId } 知道是谁调的。
 */
const guard = {
  handle(channel, handler) {
    ipcMain.handle(channel, async (event, payload) => {
      if (!isTrusted(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('untrusted sender')
      return handler(payload === undefined ? {} : payload, { windowId: windowIdOf(event.sender), sender: event.sender })
    })
  },
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

// ─── 单实例与深链 ─────────────────────────────────────────────

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  // 应用可能处于「窗口全藏、只剩托盘」的状态：先把 Dock 图标找回来
  if (process.platform === 'darwin') void app.dock?.show()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function queueUrl(url) {
  if (!shellConfig.scheme || typeof url !== 'string' || !url.startsWith(`${shellConfig.scheme}:`)) return
  pendingUrls.push(url)
  // 深链多半是系统浏览器里登录完跳回来：把窗口带到前面，用户才看得到结果
  showMainWindow()
  send('appshell:app:url', { url })
}

if (!app.requestSingleInstanceLock()) {
  // 两个实例会各起一个本地源、各自的登录态互相打架；深链在 Windows 上也靠第二实例的 argv 送达。
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    showMainWindow()
    argv.forEach(queueUrl)
  })
  app.on('open-url', (event, url) => {
    event.preventDefault()
    queueUrl(url)
  })
  extension?.beforeReady?.(extensionBase)
  void main().catch(error => {
    console.error(error)
    dialog.showErrorBox(shellConfig.appName, `启动失败：${error.message}`)
    app.quit()
  })
}

// ─── 菜单 ────────────────────────────────────────────────────

// 文字跟应用内语言走：网页换语言时经 SystemShell.setMenuLabels 送来，整份重建（Menu 改不了单项文字）。
function installMenu() {
  const template = menuTemplate({ platform: process.platform, appName: shellConfig.appName, devTools: DEV_TOOLS, labels: menuLabels })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ─── 媒体权限 ────────────────────────────────────────────────

function registerMediaPermissions() {
  const allowed = new Set(['media', 'clipboard-sanitized-write', 'notifications', 'fullscreen'])
  // 屏幕共享：getDisplayMedia 先过这一道权限，再到 lib/screen.js 的来源处理（那里只交出 select 过的来源）。
  // 不放行的话即使选好了来源也一律 NotAllowedError。
  if (shellConfig.capabilities.includes('screenCapture')) allowed.add('display-capture')
  // Windows 的系统声音走 getDisplayMedia + loopback（lib/systemaudio.js），同样要过这一道。
  if (shellConfig.capabilities.includes('systemAudio') && process.platform === 'win32') allowed.add('display-capture')
  session.defaultSession.setPermissionCheckHandler((contents, permission) =>
    allowed.has(permission) && contents !== null && isTrusted(contents))
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(allowed.has(permission) && isTrusted(contents))
  })
}

// ─── 主窗口 ──────────────────────────────────────────────────

function createWindow() {
  const w = shellConfig.window
  const defaults = {
    width: w.width,
    height: w.height,
    minWidth: w.minWidth,
    minHeight: w.minHeight,
    title: shellConfig.appName,
    show: false,
    // 页面画出来之前的底色，与启动画面同色
    backgroundColor: shellConfig.backgroundColor,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 窗口最小化 / 被遮挡时不节流定时器：录音、实时转写依赖页面持续运行。
      backgroundThrottling: false,
      devTools: DEV_TOOLS,
      // 预加载在沙箱里读不了文件；启用了哪些能力组、运行信息经 argv 告诉它，只挂对应插件。
      additionalArguments: [...shellArgs, '--appshell-window-id=main'],
    },
  }
  // 扩展可以调整窗口外观、追加给预加载的启动参数；预加载脚本与隔离设置不交给它改
  const options = extensionHooks?.windowOptions ? extensionHooks.windowOptions(defaults) : defaults
  mainWindow = new BrowserWindow({
    ...options,
    webPreferences: {
      ...options.webPreferences,
      preload: defaults.webPreferences.preload, contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  })
  systemShell?.attach(mainWindow)
  mainWindow.once('ready-to-show', () => mainWindow.show())
  // 站外链接交给系统浏览器，主窗口只留在自己的源上。
  // 能力组 windows：页面可以 window.open('about:blank', '<窗口 id>', 'width=…,height=…') 开一扇自己往里渲染的窗口。
  const opener = mainWindow
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName, features }) => {
    if (windowManager && url === 'about:blank' && isSameOrigin(opener.webContents.getURL(), siteOrigin)) {
      const popup = windowManager.popupRequest(frameName, features)
      if (popup) return popup
    }
    if (/^https?:/.test(url) && !isSameOrigin(url, siteOrigin)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('did-create-window', (child, details) => windowManager?.adoptPopup(child, details.frameName))
  // 加载失败时 ready-to-show 不会来，窗口就一直藏着（表现是「点了图标什么也没发生」）：至少让用户看到错误页
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return
    console.error(`页面加载失败（${code}）：${description} - ${url}`)
    if (!opener.isDestroyed()) opener.show()
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isSameOrigin(url, siteOrigin)) return
    event.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })
  // 同源地址被服务端 302 到站外（SSO、开放重定向）时 will-navigate 不会再触发：在这里同样拦下
  mainWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    const target = event.url ?? url
    const mainFrame = event.isMainFrame ?? isMainFrame
    if (!mainFrame || isSameOrigin(target, siteOrigin)) return
    event.preventDefault()
    if (/^https?:/.test(target)) void shell.openExternal(target)
  })
  const created = mainWindow
  mainWindow.on('closed', () => {
    // 旧窗口的 closed 可能迟到于新窗口建好，只清自己
    if (mainWindow === created) mainWindow = null
    windowManager?.closePopups()
  })
  extensionHooks?.mainWindowCreated?.(mainWindow)
  void mainWindow.loadURL(siteOrigin)
}

// ─── 装配 ────────────────────────────────────────────────────

async function main() {
  if (process.platform === 'win32') app.setAppUserModelId(shellConfig.appId)
  await app.whenReady()
  if (shellConfig.scheme) {
    if (process.defaultApp) app.setAsDefaultProtocolClient(shellConfig.scheme, process.execPath, [path.resolve(process.argv[1])])
    else app.setAsDefaultProtocolClient(shellConfig.scheme)
  }
  process.argv.forEach(queueUrl)
  installMenu()
  const userData = app.getPath('userData')
  // 本地站点启动、启动口令 cookie 写入之前：接旧外壳的端口；换了后端环境就清会话数据（会连 cookie 一起清）。
  if (shellConfig.legacySitePortFile) {
    try {
      adoptLegacySitePort(userData, shellConfig.legacySitePortFile)
    } catch (error) {
      console.error('接管旧外壳的本地站点端口失败：', error)
    }
  }
  if (shellConfig.installReceipt) {
    try {
      await resetSessionIfEnvironmentChanged({
        platform: process.platform, isPackaged: app.isPackaged, executablePath: app.getPath('exe'),
        receiptPath: path.resolve(userData, shellConfig.installReceipt), session: session.defaultSession,
        environment: { publicOrigin: shellConfig.publicOrigin, apiTarget: shellConfig.apiTarget, apiPath: shellConfig.apiPath },
      })
    } catch (error) {
      // 清不掉旧环境的登录数据时不能带着它们继续（会把一个环境的凭证发给另一个环境）
      console.error('换环境后清理会话数据失败：', error)
      dialog.showErrorBox(shellConfig.appName, '无法安全启动：重新安装后旧的登录数据没能清除。请重新打开应用再试。')
      app.exit(1)
      return
    }
  }
  await extension?.ready?.(extensionBase)

  // 能力组 recording：录音原件的本地文件库（RecordingLocalFile）。本地站点的回放端点要用它，所以在站点之前建。
  const recordingFiles = shellConfig.capabilities.includes('recording')
    ? createRecordingFiles({
      userDataPath: userData,
      defaultDirectory: path.join(app.getPath('documents'), ...shellConfig.recordingDirectory.split('/')),
      installDirectory: app.isPackaged ? path.dirname(app.getPath('exe')) : null,
    })
    : null
  let webBundles = null
  if (shellConfig.hotUpdate) {
    webBundles = await startWebBundleUpdater({
      bakedRoot: WEB_ROOT, userDataDir: userData, appId: shellConfig.appId, environment: shellConfig.environment,
      apiTarget: shellConfig.apiTarget, apiPath: shellConfig.apiPath, latestPath: shellConfig.hotUpdate.latestPath,
      apply: shellConfig.hotUpdate.apply,
    })
  }
  const site = await startLocalSite({
    webRoot: () => (webBundles ? webBundles.currentWebRoot() : WEB_ROOT),
    apiPath: shellConfig.apiPath, apiTarget: shellConfig.apiTarget, userDataDir: userData,
    handle: recordingFiles ? (req, res) => recordingFiles.serve(req, res) : null,
    webBundles: webBundles && { prefix: shellConfig.hotUpdate.endpointPrefix, applyMode: shellConfig.hotUpdate.apply, ...webBundles },
    // 外壳身份牌：真网页上这个路径会被 SPA fallback 接成 HTML，页面靠 content-type 认出自己在桌面外壳里
    desktopInfo: shellConfig.hotUpdate && {
      path: `${shellConfig.hotUpdate.endpointPrefix}/desktop-info`,
      body: {
        version: app.getVersion(), arch: process.arch, site_origin: shellConfig.publicOrigin,
        platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
      },
    },
  })
  siteOrigin = site.origin
  // 启动口令必须在开窗前写进 cookie：第一个请求就是 loadURL 的 GET /，没有口令会 403。
  // 不设过期时间 = 会话 cookie，不落盘；httpOnly，页面脚本读不到。
  await session.defaultSession.cookies.set({ url: site.origin, name: NONCE_COOKIE, value: site.nonce, httpOnly: true, sameSite: 'strict' })
  registerMediaPermissions()

  guard.handle('appshell:app:info', async () => ({
    appName: shellConfig.appName, appId: shellConfig.appId, version: app.getVersion(), environment: shellConfig.environment,
    platform: process.platform, arch: process.arch, capabilities: shellConfig.capabilities,
    publicOrigin: shellConfig.publicOrigin, osVersion: runtimeInfo.osVersion, systemVersion: runtimeInfo.systemVersion,
  }))
  guard.handle('appshell:app:takeUrls', async () => pendingUrls.splice(0))
  guard.handle('appshell:app:openUrl', async ({ url }) => {
    if (typeof url !== 'string' || url.length > 4096) throw new Error('INVALID_ARGUMENT: url 无效')
    let parsed
    try { parsed = new URL(url) } catch { throw new Error('INVALID_ARGUMENT: url 无效') }
    const allowed = ['http:', 'https:', 'tel:', 'mailto:']
    if (!allowed.includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('INVALID_ARGUMENT: 只允许 https / http / tel / mailto 链接')
    }
    // tel / mailto 没有 hostname，必须还有内容；http(s) 必须有主机名
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' ? !parsed.hostname : !parsed.pathname) {
      throw new Error('INVALID_ARGUMENT: 只允许 https / http / tel / mailto 链接')
    }
    await shell.openExternal(parsed.toString())
    return { opened: true }
  })
  // 桌面没有系统分享面板：方法存在，但按契约 reject UNSUPPORTED。
  guard.handle('appshell:app:share', async () => {
    throw new Error('UNSUPPORTED: 桌面端不支持系统分享')
  })
  registerPermissions({
    guard,
    declared: [...shellConfig.permissions, ...(shellConfig.capabilities.includes('systemAudio') ? ['systemAudio'] : [])],
  })
  if (webBundles) {
    // 与 Android 的 WebBundleUpdater 同名；下载由主进程在后台完成，页面只查询、启用、确认。
    guard.handle('appshell:webbundle:info', async () => ({
      shellVersion: app.getVersion(), bundleVersion: webBundles.activeVersion(), bakedVersion: webBundles.bakedVersion(),
      apply: shellConfig.hotUpdate.apply,
    }))
    guard.handle('appshell:webbundle:pending', async () => ({ pending: webBundles.pending() }))
    guard.handle('appshell:webbundle:activate', async () => {
      const ok = await webBundles.apply()
      if (ok && mainWindow && !mainWindow.isDestroyed()) setImmediate(() => mainWindow.webContents.reload())
      return { ok }
    })
    guard.handle('appshell:webbundle:notifyReady', async () => {
      await webBundles.confirmReady()
    })
  }

  let recorder = null
  let recordingFilesIpc = null
  if (shellConfig.capabilities.includes('recording')) {
    recorder = createRecorder({ root: path.join(userData, 'appshell-recordings'), guard })
    recordingFilesIpc = registerRecordingFiles({
      guard, files: recordingFiles, dialog,
      windowOf: contents => BrowserWindow.fromWebContents(contents),
    })
  }
  let uploader = null
  if (shellConfig.capabilities.includes('backgroundUpload')) {
    uploader = createUploader({
      root: path.join(userData, 'appshell-uploads'),
      allowedRoots: [path.join(userData, 'appshell-recordings')],
      debug: shellConfig.debug,
      guard,
      emit: (event, data) => send('appshell:upload:event', { event, data }),
      // 本地录音在用户自选的目录里（数据目录之外）：按 RecordingLocalFile 的索引校验后才收
      resolveRecording: recordingFiles ? id => recordingFiles.describe(id) : null,
    })
    await uploader.resume()
  }
  let systemAudio = null
  if (shellConfig.capabilities.includes('systemAudio')) {
    if (process.platform === 'darwin') {
      // asar 里的文件不能执行：随包的 audiotee 在 app.asar.unpacked/bin/ 下（desktop.mjs 打包时放进去）。
      systemAudio = createSystemAudio({ binaryPath: path.join(__dirname.replace(/app\.asar$/, 'app.asar.unpacked'), 'bin', 'audiotee') })
      systemAudio.register(guard)
    } else if (process.platform === 'win32' && !shellConfig.capabilities.includes('screenCapture')) {
      registerLoopbackDisplayMedia({ electron: require('electron'), isTrusted })
    }
  }

  if (shellConfig.capabilities.includes('windows')) {
    windowManager = createWindowManager({
      electron: require('electron'), siteOrigin: () => siteOrigin, preload: path.join(__dirname, 'preload.js'),
      debug: DEV_TOOLS, appName: shellConfig.appName, userDataDir: userData, isSameOrigin,
      shellArgs, mainWindow: () => mainWindow,
      onWindowCreated: win => systemShell?.attachUnloadPrompt(win),
    })
    windowManager.register(guard)
    // 应用失焦时告诉所有窗口（悬浮窗据此决定要不要主动弹出来）
    app.on('browser-window-blur', () => setImmediate(() => {
      if (!require('electron').BrowserWindow.getFocusedWindow()) windowManager.broadcast('appshell:windows:appDeactivated', {})
    }))
  }
  if (shellConfig.capabilities.includes('system')) {
    systemShell = createSystemShell({
      electron: require('electron'), appName: shellConfig.appName, trayIcon: path.join(__dirname, 'tray.png'),
      // macOS 菜单栏模板图（desktop.tray）；@2x 由 nativeImage 按同名自动找
      trayTemplateIcon: shellConfig.trayIcons ? path.join(__dirname, 'trayTemplate.png') : null,
      mainWindow: () => mainWindow, send, isQuitting: () => quitting,
      onMenuLabels: labels => {
        menuLabels = labels
        installMenu()
      },
    })
    systemShell.register(guard)
  }

  if (shellConfig.capabilities.includes('screenCapture')) {
    createScreenCapture({ electron: require('electron'), isTrusted }).register(guard)
  }

  // ─── 通用能力组 v1（桌面）────────────────────────────────────
  // 桌面实现了 9 个：clipboard / localNotifications / secureStorage / network /
  // biometrics（仅 macOS Touch ID）/ imagePicker / screen / privacyScreen / fileSaver。
  // barcodeScanner / audioPlayer / geolocation / haptics 桌面不实现：不注册插件、不挂 handler。
  const electron = require('electron')
  const parentWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)
  let localNotifications = null
  let network = null
  let screenControl = null
  if (shellConfig.capabilities.includes('clipboard')) createClipboard({ electron }).register(guard)
  if (shellConfig.capabilities.includes('localNotifications')) {
    localNotifications = createLocalNotifications({ electron, send })
    localNotifications.register(guard)
  }
  if (shellConfig.capabilities.includes('secureStorage')) createSecureStorage({ electron, userDataDir: userData }).register(guard)
  if (shellConfig.capabilities.includes('network')) {
    network = createNetwork({ electron, send })
    network.register(guard)
  }
  // Touch ID 只有 macOS：其它平台不注册这个插件，Web 端按插件缺失降级。
  if (shellConfig.capabilities.includes('biometrics') && process.platform === 'darwin') {
    createBiometrics({ electron }).register(guard)
  }
  if (shellConfig.capabilities.includes('imagePicker')) createImagePicker({ electron, mainWindow: parentWindow }).register(guard)
  if (shellConfig.capabilities.includes('screen')) {
    screenControl = createScreenControl({ electron, mainWindow: parentWindow })
    screenControl.register(guard)
  }
  if (shellConfig.capabilities.includes('privacyScreen')) createPrivacyScreen({ mainWindow: parentWindow, send }).register(guard)
  if (shellConfig.capabilities.includes('fileSaver')) createFileSaver({ electron, mainWindow: parentWindow }).register(guard)

  if (shellConfig.capabilities.includes('workspace')) {
    const electron = require('electron')
    const parent = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)
    workspace = createWorkspace({
      userDataDir: userData,
      config: shellConfig.workspace,
      textExtract: shellConfig.capabilities.includes('textExtract'),
      // 目录只能由用户在系统选择框里选；页面拿到的是随机 workspaceId 与文件夹名，绝对路径不出主进程
      pickFolder: async ({ title }) => {
        const options = { properties: ['openDirectory', 'createDirectory'], ...(title ? { title, message: title } : {}) }
        const result = parent() ? await dialog.showOpenDialog(parent(), options) : await dialog.showOpenDialog(options)
        return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
      },
      confirm: async ({ message, detail, confirmLabel }) => {
        const options = { type: 'warning', buttons: ['取消', confirmLabel], defaultId: 0, cancelId: 0, message, detail }
        const { response } = parent() ? await dialog.showMessageBox(parent(), options) : await dialog.showMessageBox(options)
        return response === 1
      },
      trash: absolute => shell.trashItem(absolute),
      // 走 Chromium 网络栈（系统代理、证书）
      fetch: (url, init) => electron.net.fetch(url, init),
      // Node 脚本用 utilityProcess 跑：正式包关掉了 runAsNode，不能靠 ELECTRON_RUN_AS_NODE；用户也不必另装 Node
      forkNode: (script, args, options) => electron.utilityProcess.fork(script, args, {
        cwd: options.cwd, env: options.env, stdio: 'pipe', serviceName: `${shellConfig.appName} script`,
      }),
    })
    workspace.register(guard)
  }

  if (extension?.setup) {
    extensionHooks = await extension.setup({
      ...extensionBase,
      siteOrigin,
      userDataDir: userData,
      mainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      isTrusted,
      isSameOrigin: url => isSameOrigin(url, siteOrigin),
    }) ?? null
  }

  createWindow()
  app.on('activate', () => {
    if (mainWindow === null) createWindow()
    else showMainWindow()
  })

  app.on('before-quit', event => {
    if (quitting) return
    // 业务扩展先挂的监听已经拦下这次退出、在走它自己的确认：不再叠一个确认框。它确认后会再调 app.quit()，那时这里照常检查。
    if (event.defaultPrevented) return
    // 网页声明了「现在退出会丢东西」（录音中、课堂中）：拦下来先确认，确认后等网页收尾（见 lib/system.js）
    if (systemShell?.interceptQuit(event)) return
    if (!recorder?.hasActive() && !recordingFilesIpc?.hasActive()) {
      quitting = true
      return
    }
    // 录音还没停：确认后再退，并把已落盘的部分标记为中断，留给下次恢复（RecordingLocalFile 的 .part 下次启动扶正）。
    event.preventDefault()
    const choice = dialog.showMessageBoxSync(mainWindow ?? undefined, {
      type: 'warning',
      buttons: ['继续录音', '停止并退出'],
      defaultId: 0,
      cancelId: 0,
      message: '正在录音',
      detail: '退出会中断录音。已录下的部分会保留，下次打开可以恢复。',
    })
    if (choice === 1) {
      quitting = true
      void (recorder ? recorder.abandon() : Promise.resolve()).finally(() => app.quit())
    }
  })
  app.on('will-quit', () => {
    workspace?.stop()
    systemAudio?.stopAll()
    windowManager?.closeAll()
    systemShell?.destroy()
    localNotifications?.stop()
    network?.stop()
    screenControl?.stop()
    uploader?.stop()
    webBundles?.stop()
    site.server.close()
  })
  app.on('window-all-closed', () => {
    // macOS 关掉所有窗口不等于退出；后台上传在应用活着时继续。
    if (process.platform !== 'darwin') app.quit()
  })
}
