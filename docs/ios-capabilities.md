# iOS 通用能力：链接、导出到「文件」、微信、App Store 内购

原生插件提供系统原语；链接路由、后端调用与购买交付由应用负责。未实现的插件或方法不会出现在对应平台，网页应检测后降级。

## 配置

```jsonc
"capabilities": ["wechat", "inAppPurchase", "backgroundCall", "backgroundCamera", "pencilDrawing"],
"wechat": {
  "appId": "wx0000000000000000",
  "ios": { "universalLink": "https://example.com/app/" }   // 微信开放平台登记的通用链接；null = iOS 不接微信
},
"ios": {
  "requiresFullScreen": false,                 // 可选；写入 UIRequiresFullScreen
  "localizations": ["en", "zh-Hans"],          // 可选；同步 Xcode knownRegions 与 CFBundleLocalizations
  "keyboardScrollLock": false,                 // 可选；启用通用 WebView 键盘 / iPad 视口修正
  "urlSchemes": ["myapp"],                     // 自定义 URL scheme，没有写 []；微信 AppID 那个由 wechat 自动登记
  "associatedDomains": ["applinks:example.com"] // 关联域名，没有写 []；配了 wechat.ios 必须含 applinks:<通用链接域名>
}
```

生成的工程据此写入：`CFBundleURLTypes`（`urlSchemes` + 微信 AppID）、`LSApplicationQueriesSchemes`（微信的三个）、
entitlements 的 `com.apple.developer.associated-domains`、target 的系统能力（`com.apple.InAppPurchase`、`com.apple.AssociatedDomains`），
以及微信 SDK 的 Swift Package、`-ObjC`、隐私清单和静态链接检查脚本。业务扩展（`ios.extension`）里同名的数组键与之合并。

## 核心（总是启用）

### `AppControl`

```ts
AppControl.takePendingLinks(): Promise<{ links: { kind: 'url' | 'wechat'; value: string }[] }>   // 取走即清空，最多保留最近 8 条
AppControl.shareText({ title?: string; text: string }): Promise<{ cancelled: boolean }>       // 系统分享面板
AppControl.openUrl({ url: string }): Promise<{ opened: boolean }>                           // 外部浏览器
// 事件 appLinkPending（无数据）：队列有新内容，网页收到再调 takePendingLinks
```

- `kind: 'url'`：系统交给 App 的自定义 scheme 链接与通用链接（`absoluteString` 原样）。被能力组认领的回调（微信 `wx…://`、
  `<通用链接>/<AppID>/…`）不进队列。
- `kind: 'wechat'`：微信带回的 extMsg / messageExt（小程序「回到 App」按钮、微信消息拉起 App）。
- 解析成路由是网页的事：原生不判断哪个链接合法。
- Android 的 `saveImage` / `shareImage` / `exitApp` 在 iOS 不暴露（`typeof AppControl.saveImage === 'undefined'`）。

原生侧（能力组 / 业务扩展）：`AppShellLinks.shared.subscribe(url:activity:)` 接链接；`claim { url in … }` 认领自己的回调；
`post(kind:value:)` 往页面队列放消息。冷启动链接要在 `didFinishLaunching` 里订阅才接得住。

## `backgroundCall` / `backgroundCamera`

`BackgroundCall` uses AVKit's `AVPictureInPictureVideoCallViewController`: setting state while the inline page is visible prepares PiP, which may start automatically when the app becomes inactive. Its `permission()` response has `kind: 'pip'`; iOS reports `unsupported` when PiP is unavailable. The companion snapshots the WebView on resign-active, restores the page when PiP stops, and emits `action` (`toggle-mic` or `restore`) and `error` events. The `labels` keys documented in `capabilities-v2.md` are optional and unknown keys are ignored.

`BackgroundCamera` is an iOS-only, multitasking-camera primitive. It uses the 1280×720 preset, 15 fps JPEG frames, latest-frame delivery, interruption recovery, and a three-second stall watchdog. Frames are delivered to `window.__appshellNativeCameraFrame__(id, image, paused)`; when both capabilities are present the same frames feed PiP through an internal notification, without making either capability depend on the other at compile time. The app must declare the `camera` permission; `backgroundCamera` also adds the `voip` background mode and `backgroundCall` adds `audio`.

### `FileExport`

WKWebView 里 `<a download>` 不落盘；iOS 上下载类操作统一走这里，存到「文件」App。

```ts
FileExport.begin({ filename: string; size: number }): Promise<{ id: string }>   // 一次只有一个导出
FileExport.append({ id, data /* base64，编码后每块 ≤ 262144 字节；网页应留余量，如原始 128 KiB 一块 */ }): Promise<void>
FileExport.save({ id }): Promise<{ status: 'saved' | 'cancelled' }>            // 写满 size 后弹系统导出面板
FileExport.discard({ id }): Promise<void>                                       // 总要调；面板打开时拒绝
```

块超过上限回 `FILE_EXPORT_CHUNK_TOO_LARGE`（把块切小，不要原样重试），其余失败统一 `FILE_EXPORT_FAILED`。文件名只取最后一段并去掉控制字符。暂存在临时目录，下次启动清空。

## `recording`：iOS 原生后台采集

需要 `ios.backgroundRecording: true`，生成器写入 `UIBackgroundModes: audio`。`NativeRecorder` 使用原生
`AVAudioSession` / `AVAudioEngine` 采集，PCM 先落盘，完整原音同时写 AAC m4a；不是依赖 WebView 在后台继续运行。
`RecordingKeepAlive` 只管理屏幕 / 页面刷新 lease，不配置或激活录音音频会话。

- 后台不向 WKWebView 推 PCM；页面返回前台后用既有 `readChunks(afterSeq)` 按序补拉。录音中不要提前 ack，
  原生 PCM 也是进程被系统杀掉后的恢复来源。后台网页实时文字可能延迟，不能把它当作原生原音停止。
- 原生控制用户暂停意图、来电中断、路由 / 媒体服务恢复。临时系统中断发 `state=paused, reason=system`，
  iOS 允许续录后发 `recording`；网页不要把这个临时状态再变成 `NativeRecorder.pause()`，否则会取消原生恢复。
- `state=interrupted` 保留给不可自动续录 / 恢复失败。页面应暂停业务流程并提示手动继续。返回前台会重发当前状态，
  `getStatus` 同样返回 `state` / `reason`，不把已经停采的会话伪装成正常录音。手动暂停不会被系统通知自动恢复。
- 原生每秒检查音频引擎和采样进展；三秒没有采样回调才重建，最多连续两次，无进展则报告 `capture-stalled`。
  静音样本也算进展，不用声音大小判断是否断采；不会在真实系统中断或用户暂停时抢占麦克风。
- iOS 17+ 不再发送旧的 suspended interruption reason；兼容分支只处理迟到的旧通知，不将它认作新中断。
  现代 iOS 的无通知断采由原生看门狗、音频引擎配置变化和返回前台检查处理。

模板原生代码变更需要重新打安装包。网页热更新不能修改已安装壳的后台权限、音频会话或恢复逻辑。
模拟器通过不代表真机锁屏、来电、蓝牙切换或长时录音通过；这些必须在目标 iPhone 上核对完整原音。

## `wechat`（iOS 需要 `wechat.ios`）

```ts
WechatAuth.isAvailable(): Promise<{ available: boolean }>                      // SDK 注册成功且装了微信
WechatAuth.authorize(): Promise<{ code: string } | { cancelled: true }>         // snsapi_userinfo，nonautomatic（与 Android 一致）
WechatShare.isAvailable(): Promise<{ available: boolean }>
WechatShare.shareMiniProgram({ userName, path, version, webpageUrl, title, description? }): Promise<{ status: 'opened' }>
WechatShare.openMiniProgram({ userName, path, version }): Promise<{ launched: true }>
```

- `version`：`release` / `trial` / `develop`。`userName` 是小程序原始 ID（`gh_…`），由网页决定，原生只校验格式。
- `shareMiniProgram` 只表示微信界面已拉起：微信不再回传可信的分享结果（与 Android 一致）。卡片封面是「App 名 + 标题」的图。
- 拒绝码：`WECHAT_UNAVAILABLE`（不在前台 / SDK 注册失败）、`WECHAT_NOT_INSTALLED`、`WECHAT_BUSY`、`WECHAT_INVALID_REQUEST`、
  `WECHAT_AUTH_FAILED`、`WECHAT_SHARE_FAILED`、`WECHAT_TIMEOUT`（授权 10 分钟没回来）。
- 没有 `WechatPay`：iOS 用不含支付的 SDK（App Store 里数字商品必须走内购）。
- SDK：`OpenSDK2.0.9_NoPay`，Swift Package 二进制由 SPM 从 `dldir1.qq.com` 下载，校验和钉死；首次构建要能访问该地址。
  归档（`ACTION=install`）时检查脚本确认 WXApi 已静态链进可执行文件，并删掉 Xcode 多嵌入的空壳 `WechatOpenSDK.framework`。

## `inAppPurchase`（只有 iOS）

StoreKit 2 原语。**原生不接任何后端**：网页拿 `transactionId` / `jws` 交给自己的服务端校验发货，成功后调 `finish`。
没 finish 的交易就是持久的补发队列（App 重启、页面重载都不丢），下次 `transactions()` 还会出现。

```ts
interface Transaction {
  transactionId: string; originalTransactionId: string; productId: string
  productType: 'autoRenewable' | 'nonRenewable' | 'consumable' | 'nonConsumable'
  appAccountToken: string | null      // 小写 UUID
  environment: string                 // 'Production' | 'Sandbox' | 'Xcode'
  purchaseDate: number; expirationDate: number | null; revocationDate: number | null   // 毫秒
  isUpgraded: boolean; ownershipType: 'purchased' | 'familyShared'
  verified: boolean                   // StoreKit 本机验签；服务端仍须向 Apple 复核
  jws: string
}
InAppPurchase.getInfo(): Promise<{ bundleId: string; canMakePayments: boolean; storefront: string | null }>
InAppPurchase.products({ productIds: string[] }): Promise<{ products: Product[]; invalidProductIds: string[] }>
//   Product = { id, type, displayName, description, displayPrice, price /* 十进制字符串 */, currency,
//               subscription: { periodUnit: 'day'|'week'|'month'|'year'; periodValue; groupId } | null }
InAppPurchase.purchase({ productId, appAccountToken /* UUID */ }):
  Promise<{ status: 'purchased'; transaction: Transaction } | { status: 'cancelled' } | { status: 'pending' }>
InAppPurchase.transactions(): Promise<{ unfinished: Transaction[]; current: Transaction[] }>   // 待发货 / 当前有效权益
InAppPurchase.finish({ transactionId }): Promise<{ finished: boolean }>                         // 找不到返回 false
InAppPurchase.restore(): Promise<void>                // AppStore.sync()，会要求登录 Apple 账号
InAppPurchase.manageSubscriptions(): Promise<void>    // 系统订阅管理面板
// 事件 transactionUpdated → { transaction }：Transaction.updates（续订、家长批准、其他设备购买、退款）
```

- `Transaction.updates` 在 App 启动时就开始监听（Apple 要求）；页面加监听前收到的先留着，加监听时补发。
- `purchase` / `restore` / `manageSubscriptions` 同一时间只能有一个（否则 `IAP_BUSY`），进行中挡住下拉刷新。
- 拒绝码：`IAP_BUSY`、`IAP_INVALID_ARGUMENT`、`IAP_PRODUCT_UNAVAILABLE`、`IAP_UNAVAILABLE`、`IAP_CANCELLED`（restore 时用户取消）、`IAP_FAILED`。
- 自动签名据 target 上的 `com.apple.InAppPurchase` 配置 App ID；商品、订阅组、协议税务在 App Store Connect 里配。

## 验证

模拟器 Debug 包可以用 `SIMCTL_CHILD_APPSHELL_PROBE_SCRIPT` / `SIMCTL_CHILD_APPSHELL_PROBE_OUT` 在页面里跑脚本检查插件是否登记、
方法是否可调（`products` 在模拟器里能取到 App Store Connect 上已配置的商品）。微信授权 / 分享、真实购买只能真机 + TestFlight / Sandbox 验收。
