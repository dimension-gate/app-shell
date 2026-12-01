# 配置参考

在应用目录放置本地 `appshell.config.json`，使用 `schemaVersion: 1`。CLI 向上查找这个文件，资源路径与构建命令以配置所在目录为基准。`appshell config` 校验并打印公开摘要；未知字段会报错。除明确可省略的字段外，未使用的字段也须显式填写所允许的 `null`、`[]` 或 `{}`。

`environments` 只有一套时，CLI 自动选用该环境，可以省略 `--env`；有多套时必须用 `--env <名称>` 指定其中之一。自动选择不会改写环境名，`APPSHELL_ENV`、产物名和热更新清单仍使用原名。

## `webview` 引擎

可从 [完整 Demo 配置](../examples/demo/appshell.config.json) 开始。示例使用保留域名和占位标识，不包含发布账号或签名材料。

| 字段 | 说明 |
| --- | --- |
| `schemaVersion` | 固定 `1` |
| `engine` | `webview` 或 `nsh`；本表描述 `webview` |
| `app.name` | 显示名，也用作产物文件名前缀 |
| `app.version` | 三段式应用版本；Android 用作 versionName，iOS 与桌面分别使用各自的版本字段 |
| `web.command` | 构建命令数组，不经过 shell，例如 `["npm","run","build:shell"]` |
| `web.outDir` | 构建产物目录（含 `index.html`） |
| `web.version` | Web 版本号（热更新比新旧用）的来源，二选一：`{ "packageJson": "package.json" }` 或 `{ "env": "APPSHELL_WEB_VERSION" }`（例如由 CI 注入；未设置会报错） |
| `environments.<名>.buildEnv` | 该环境构建 Web 时额外注入的环境变量；`APPSHELL_` 前缀保留 |
| `capabilities` | 能力组数组：`recording` / `hotUpdate` / `wechat` / `backgroundUpload` / `push` / `inAppPurchase` / `backgroundCall` / `backgroundCamera` / `pencilDrawing`（参见 [iOS 通用能力](ios-capabilities.md)），以及通用原生能力（[capabilities-v2.md](capabilities-v2.md)）：`windows`（桌面多窗口）/ `system`（桌面托盘、主窗口控制、退出确认、隐私设置）/ `screenCapture`（三端屏幕共享，见 [screen-capture.md](screen-capture.md)）/ `workspace`（桌面本地工作区：用户选定文件夹上的文件原语、同步、脚本）/ `textExtract`（桌面文本提取，需同时启用 `workspace`）/ `systemAudio`（桌面系统声音：macOS 14.2+ 的 `SystemAudio` PCM 插件，Windows 给 `getDisplayMedia` 补 loopback；必须配置 `desktop` 且写 `desktop.mac.usageDescriptions.NSAudioCaptureUsageDescription`。Android 的 `SystemAudio` 仍随 `recording` 提供），以及通用能力组 v1：`clipboard` / `localNotifications` / `secureStorage` / `network` / `barcodeScanner` / `biometrics` / `audioPlayer` / `imagePicker` / `geolocation` / `screen` / `haptics` / `privacyScreen` / `fileSaver`（`barcodeScanner` 需声明 `camera`、`geolocation` 需声明 `location`、`localNotifications` 需声明 `notifications`；`imagePicker` 的相册选择不强制权限）。某端没有实现的能力组不会进该端工程，网页按插件是否存在降级 |
| `permissions` | 用到的系统权限：`microphone` / `camera` / `notifications` / `photos` / `location`；`recording` 需要 microphone，`push` 需要 notifications |
| `navigation.nativeBackEvent` | Android 返回键先派发给页面的事件名，页面 `preventDefault` 即拦截 |
| `navigation.rootPages[]` | 根页：`path` + `childQuery`（带这些 query 视为子页，写 `key` 或 `key=value`） |
| `navigation.shortcuts[]` | Android 桌面长按快捷方式，最多 4 个；`icon` 只能用系统图标 |
| `theme.*` | 启动画面与原生底色，`#RRGGBB` |
| `strings.*` | 原生文案；启用 `recording` 时需要通知渠道、标题、正文；启用 `screenCapture` 时需要 `screenCaptureNotificationChannel` / `screenCaptureNotificationTitle` / `screenCaptureNotificationText` / `screenCaptureStop` |
| `screenCapture` | 启用 `screenCapture` 时 `{ allowedHosts, broadcastName }`，否则 `null`。`allowedHosts`：推流 / 续租 / 回放上传允许的域名（含子域）；`broadcastName`：iOS 广播面板里的扩展名 |
| `workspace` | 启用 `workspace` 时 `{ allowedHosts, defaultIgnore, legacyImport }`，否则 `null`（必须显式写）。`allowedHosts`：`Workspace.upload` / `download` 允许的域名（含子域，只接受 https）；`defaultIgnore`：每个工作区都生效、网页改不掉的排除规则（gitignore 子集，如 `.git/`、`*.env`；不要就写 `[]`）；`legacyImport`：首次启用时从旧外壳扩展迁移本机记录，没有写 `null`，否则 `{ grantsFile, identityFile, stateFile }`（相对 userData 的路径，后两项可为 `null`）：`grantsFile` 内容为 `{ "bindings": { "<tag>": { "root": "<绝对路径>", "ignoreRules"?: [..], "scriptsAllowed"?: bool, "boundAt"?: 毫秒 } } }`，每项成为一个 tag 为键名的工作区；`identityFile` 为 `{ "deviceId": "<uuid>" }`，沿用为 `Workspace.identity().deviceId`；`stateFile` 必须含一个 `{tag}`，文件内容原样成为该工作区的 `getState()`。只在本机还没有工作区记录时迁移一次，旧文件保留。接口见 [capabilities-v2.md](capabilities-v2.md) §2.6 |
| `wechat` | 启用 `wechat` 时 `{ "appId": "wx…", "ios": { "universalLink": "https://…/" } }`，否则 `null`。`ios` 是微信开放平台登记的通用链接（https、以 `/` 结尾），写 `null` 表示 iOS 不接微信；配了就要求 `ios.associatedDomains` 含 `applinks:<该域名>`。见 [ios-capabilities.md](ios-capabilities.md) |
| `push` | 启用 `push` 时必填，否则 `null`。`android.provider` 固定 `jpush`，`android.appKey` 为极光 AppKey，`android.channels` 可含 `xiaomi {appId, appKey}`、`oppo {appId, appKey, appSecret}`（自动加 OP-）、`vivo {appId, appKey}`、`honor {appId}`、`meizu {appId, appKey}`（自动加 MZ-）、`huawei {servicesFile}`（agconnect-services.json 相对路径）；`ios.provider` 固定 `apns`，`ios.environment` 为 `development` / `production`。**个推**：`android` 写 `{ "provider": "getui", "appId", "channels", "notificationChannel": { id, name }, "tap": { scheme, host, path } }`，`channels` 可含 `huawei {appId}`、`xiaomi {appId, appKey}`、`oppo {appKey, appSecret}`、`vivo {appId, appKey}`、`honor {appId}`；`tap` 是厂商通道点开通知的入口（后端下发的 intent 指向 `scheme://host/path`，URI 查询参数与字符串 extras 作为通知 `data`） |
| `android.applicationId` | 安装包名 |
| `android.versionCode` | 单调递增整数，必须高于已发布的包 |
| `android.storageDir` | 录音与图片在 Documents / Pictures 下的目录名 |
| `android.resources` | res 覆盖目录（图标、启动图标、微信分享封面） |
| `android.nativeHttp` | 是否启用 CapacitorHttp 全局接管 fetch/XHR（`https://localhost` 已被后端 CORS 允许时为 false） |
| `android.urlSchemes` | 自定义 URL scheme（小写，可省略，缺省 `[]`）；为每个 scheme 生成 Manifest `intent-filter`，到达的链接进 `AppControl.takePendingLinks` |
| `android.hotUpdate` | 开了 `hotUpdate` 能力组时必填，否则 `null`：`apply` 在 Android / iOS 上只接受 `next-launch`（原生后台查询、下载，下次冷启动切换；页面不再有安装/激活入口）。`prompt` 已从移动端收回，校验时会提示迁移到 `next-launch`。`latestUrl` 每个环境一条 https 地址，返回 `{version,url}`。桌面 `desktop.hotUpdate.apply` 仍支持 `next-launch` / `prompt` |
| `android.legacyActivities` | 从别的工程迁过来时旧版本的入口 Activity 全名（如 `com.example.legacy.MainActivity`），生成不带 LAUNCHER 的 activity-alias，升级后桌面图标仍能找到入口；没有写 `[]` |
| `android.extension` | 业务扩展（Android 库模块）：`dir`（只含 `src/`）、`plugins`（Capacitor 插件完整类名）、`dependencies`（Maven 坐标，版本写死）、`repositories`（额外 https 仓库）、`manifestPlaceholders`；没有写 `null`，见 [desktop-extension.md](desktop-extension.md#android) |
| `android.signing.propertiesFile` | 签名配置文件（storeFile/storePassword/keyAlias/keyPassword）的相对路径，可为 `null`；release 构建必填。其中 `storeFile` 按配置文件所在目录解析 |
| `ios.bundleId` / `ios.version` / `ios.buildNumber` | Bundle ID、iOS 自己的版本线（不低于已上架版本，与 `app.version` 分开）与 build 号（以 App Store Connect 线上为准递增） |
| `ios.hotUpdate` | 开了 `hotUpdate` 能力组时必填，否则 `null`：`apply` 只接受 `next-launch`（原生后台查询、下载，下次冷启动切换；页面不再有安装/激活入口；`prompt` 会提示迁移）、`latestUrl`（每个环境一条查询最新热更新包的 https 地址，返回 `{version,url}`）、`bundleAppId`（接受的热更新包清单里的 appId；与 Android 共用一份 shell 构建时填 `android.applicationId`） |
| `ios.urlSchemes` | 自定义 URL scheme（小写），没有写 `[]`；到达的链接进 `AppControl.takePendingLinks`。微信 AppID 的 scheme 由 `wechat` 自动登记，不要写在这里 |
| `ios.associatedDomains` | 关联域名（`applinks:` / `webcredentials:` / `activitycontinuation:` + 域名），没有写 `[]`；非空时 target 带上 `com.apple.AssociatedDomains` |
| `ios.extension` | 业务扩展（`dir` / `plugins` / `systemCapabilities` / `resources` / `packages` / `infoPlist` / `entitlements` / `linkerFlags` / `buildScripts`），没有写 `null`，见 [desktop-extension.md](desktop-extension.md) |
| `ios.deploymentTarget` | 最低 iOS 版本，如 `17.0` |
| `ios.deviceFamily` | `"1"` iPhone，`"1,2"` iPhone + iPad |
| `ios.teamId` | Apple 团队 ID，可为 `null`（只能出模拟器包） |
| `ios.resources` | 含 `AppIcon.appiconset`（可选 `Splash.imageset`）的目录 |
| `ios.nativeHttp` | `capacitor://localhost` 不在后端 CORS 白名单时设为 true |
| `ios.backgroundRecording` | 启用后写入 `UIBackgroundModes: audio`，`NativeRecorder` 在后台 / 锁屏继续采集；需要 `recording` 能力。上架审核需说明录音用途 |
| `ios.pullToRefresh` | `enabled` + `blockSelector`（页面出现该元素时禁用下拉刷新，可为 `null`） |
| `ios.usageDescriptions` | Info.plist 权限文案，与 `permissions` 一一对应：microphone→`NSMicrophoneUsageDescription`、camera→`NSCameraUsageDescription`、photos→`NSPhotoLibraryAddUsageDescription`、location→`NSLocationWhenInUseUsageDescription`；缺的和多的都报错 |
| `environments.<名>.desktop` | 配置了 `desktop` 时必填，否则 `null`：`apiTarget`（本地站点转发的后端 https 源）、`publicOrigin`（对外链接用的公网站点地址：桌面页面跑在本地站点，自己的 origin 发出去没人打得开）、`buildEnv`（桌面网页版构建的环境变量）、`devTools`（正式包是否保留开发者工具与「重新加载」菜单；Debug 包总是保留） |
| `desktop` | 不做桌面端时为 `null`。`appId`（mac Bundle ID / Windows AppUserModelID）、`version`（桌面安装包自己的版本线，与 `app.version` 分开）、`web.command` / `web.outDir`（同源网页版构建）、`apiPath`（同源 API 前缀）、`scheme`（深链 scheme，可 `null`）、`window`（`width` / `height` / `minWidth` / `minHeight`）、`resources`（含 1024×1024 的 `icon.png`）。mac 权限说明复用 `ios.usageDescriptions`，`mac.usageDescriptions` 补桌面专有的（如系统声音），`mac.localizedUsageDescriptions` 给各语言的弹窗文案（键是 `.lproj` 目录名，没有写 `{}`）。`extension`：业务扩展（`command` / `dir` / `asarUnpack`），没有写 `null`，见 [desktop-extension.md](desktop-extension.md)。`tray`：托盘图标 `{ icon, macTemplateIcon }`（`desktop.resources` 下的 png；`icon` 给 Windows，`macTemplateIcon` 是 macOS 菜单栏模板图，同目录要有 `@2x`），只有开了 `system` 能力组才能非 `null`，`null` 时托盘用缩小的应用图标。`legacySitePortFile`：从旧外壳升级来的应用，旧外壳记本地站点端口的文件名（userData 下）；首次启动接过来再改名 `.migrated`，登录态与本地数据不丢；没有写 `null`。`installReceipt`：macOS 安装收据（相对 userData 的 `.json`，可以是上一级目录，如 `../.myapp-installation.json`）：后端环境（`publicOrigin` / `apiTarget` / `apiPath`）变了就在页面加载前清会话数据，只换了安装包就清缓存；`null` 不检查。`recordingDirectory`：录音原件（`RecordingLocalFile`）的默认保存目录，相对「文稿」目录、用 `/` 分隔（如 `Demo/Recordings`），用户可在应用里改；开了 `recording` 能力组时写路径，没开写 `null`。开了 `hotUpdate` 能力组时 `hotUpdate` 必填：`latestPath`（相对 `apiPath` 的查询路径，返回 `{version,url}`）、`endpointPrefix`（本地端点前缀，如 `/__demo`）、`apply`（`next-launch` 下次冷启动自动切换 / `prompt` 等页面启用）；没开写 `null` |
| `miniprogram` | 仅 `webview` 引擎，可选：不用时省略或写 `null`；启用时 `{ appId, version, libVersion, entryPath, extension, routes, share, sitemap, actions }`。独立小程序 AppID / 三段式版本 / 锁定基础库版本；`entryPath` 是受控站点下的路径（如 `/login`），不能是外部 URL。详见 [miniprogram.md](miniprogram.md) |
| `miniprogram.routes` | 固定小程序页面 → 站内路径的数组，不用写 `[]`。每条 `{ page, environment, targets }`：`page` 不含后缀；`environment` 为 `null`（构建环境）、环境名（固定）或 `{ param, values }`（按查询参数值选环境）；`targets` 按序匹配 `{ params: { 名: "^正则$" }, path: "/share/{名}" }`，参数 URI 解码一次后代入，无参数目标只能放最后，都不匹配回到 `entryPath`。详见 [miniprogram.md](miniprogram.md#纯网页小程序固定页面路由网页声明分享卡片sitemap) |
| `miniprogram.share` | `null` 或 `{ image }`：默认分享图（仓库内 .jpg/.jpeg/.png，≤1 MiB）；网页用 `appshell:share` 消息声明卡片标题与站内路径 |
| `miniprogram.sitemap` | `null`（不生成）或 `{ rules }`：每条 `action` / `page` / `params` / `matching` / `priority` 五键必填，不用写 `null` |
| `miniprogram.actions` | 网页可用 `wx.miniProgram.navigateTo` 打开的通用原生页，不用写 `[]`：`previewImage`（微信原生大图）、`copyText`（微信剪贴板）、`shareTimeline`（不含 web-view 的卡片页，可分享到朋友圈）；前两个只在 web-view 宿主页之上执行 |
| `miniprogram.extension` | 没有扩展写 `null`；否则 `{ command, dir }`：命令数组生成 `dir` 下的原生页面与声明，不经过 shell；不能覆盖通用壳或生成的环境配置 |
| `environments.<名>.miniprogram` | 顶层未启用时省略或写 `null`（写了对象会报错，不会静默忽略）；启用后每个环境必填 `{ siteOrigin, apiOrigin }`。`siteOrigin` 是网页的 HTTPS origin；原生页 API origin 不用时显式写 `null`。不读取 desktop 配置、不猜测其他环境 |
| `harmony` | 可省略的 webview 平台段；配置后生成 `.appshell/harmony` ArkWeb 工程。必须显式写 `bundleName`、`version`、`versionCode`、`targetSdkVersion`（当前 `26.0.0`）、`compatibleSdkVersion`（当前 `6.1.1(24)`）、`resources`（含 `app_icon.png`）、`web`（browser 构建命令与 `outDir`）、逐环境 `environments.<名>.siteOrigin/buildEnv`、`apiPrefixes`（走真实网络的路径：目录前缀放行自身与其下路径，单个文件的完整路径如 `/demo/a.mp3` 只放行它自己；其余包里没有的文件一律 404，不回退远端）、本端 `capabilities/permissions`、`toolchainEnv`、`signing` 和 `strings`。全局能力是并集；当前本端支持 `recording` 的 Web 录音辅助，以及 `clipboard`、`localNotifications`、`secureStorage`、`network`、`audioPlayer`、`imagePicker`、`geolocation`、`screen`、`privacyScreen`、`fileSaver`；权限只支持 `microphone`。不提供 NativeRecorder、推送、微信、后台上传或热更新。`harmony.signing` 可为 `null`，只能生成未签名 debug HAP；release 构建必须签名。工具链 JSON 和签名 JSON 由配置中指定的环境变量指向，不扫描 PATH 或猜测路径。详见 [HarmonyOS 指南](harmony.md) |

## iOS 系统界面的语言

Web 产物可以在根目录提供 `appshell-localizations.json`。文件使用非空的 BCP 47 语言标识数组，如 `["zh-Hans", "en"]`。AppShell 将这些语言并入主 App 的 `CFBundleLocalizations`，让 iOS 按系统或 App 的首选语言显示文件选择等系统控件。语言列表随原生包安装生效。

## `nsh` 引擎

参考 [nsh-hello](../examples/nsh-hello/appshell.config.json)。配置使用 `schemaVersion: 1`，用 `nsh.version` 锁定本机 CLI 版本，`nsh.dir` 和 `nsh.entry` 指定源码位置和入口。通过 `environments.<名>.values` 传递应用可读取的值，不要在里面放密钥。NSH 的 `android`、`ios`、`desktop` 和 `ota` 配置独立于 WebView 字段；示例将 `ota` 与签名材料留空。NSH 目标为 Android、iOS、桌面和 Web，不走本文的 WebView 热更新或上传命令。
