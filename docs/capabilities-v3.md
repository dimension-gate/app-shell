# 通用能力组 v1（共享契约）

状态：已包含在未发布版本中（Android / iOS / 桌面 / HarmonyOS 按下表支持）。原生行为需要在目标平台上验证。

这 13 个能力组只提供平台原语，不含业务语义；插件名、方法名、参数与返回在支持的平台上完全一致。
某端做不到就不注册该插件，网页用 `xxxAvailable()` 判断后降级。设计原则见
[capabilities-v2.md](capabilities-v2.md)。

## 平台矩阵

| 能力组 | 插件 | Android | iOS | 桌面 | 鸿蒙 |
|---|---|---|---|---|---|
| `clipboard` | `Clipboard` | ✅ | ✅ | ✅ | ✅ |
| `localNotifications` | `LocalNotifications` | ✅ | ✅ | ✅ | ✅ |
| `secureStorage` | `SecureStorage` | ✅ Keystore | ✅ Keychain | ✅ safeStorage | ⚠️ 应用沙箱 preferences（**非加密存储**） |
| `network` | `Network` | ✅ | ✅ | ✅ | ✅ |
| `barcodeScanner` | `BarcodeScanner` | ✅ | ✅ | — | — |
| `biometrics` | `Biometrics` | ✅ | ✅ | ✅ 仅 macOS Touch ID | — |
| `audioPlayer` | `AudioPlayer` | ✅ | ✅ | — | ✅ |
| `imagePicker` | `ImagePicker` | ✅ | ✅ | ✅ | ✅ |
| `geolocation` | `Geolocation` | ✅ | ✅ | — | ✅ |
| `screen` | `Screen` | ✅ | ✅ | ✅ | ✅ |
| `haptics` | `Haptics` | ✅ | ✅ | — | — |
| `privacyScreen` | `PrivacyScreen` | ✅ | ✅ | ✅ | ✅ |
| `fileSaver` | `FileSaver` | ✅ | ✅ | ✅ | ✅ |

「—」表示该端不注册插件；网页按插件是否存在降级。核心 `AppControl` 扩展不占能力组，始终编入。

## 配置

```json
{
  "capabilities": ["clipboard", "localNotifications", "secureStorage", "network"],
  "permissions": ["notifications", "camera", "location"],
  "android": { "urlSchemes": ["myapp"] }
}
```

- `barcodeScanner` 必须声明 `camera`；`geolocation` 必须声明 `location`；`localNotifications` 必须声明 `notifications`。
  `imagePicker` 的相册选择不强制权限（相机来源需要 `camera`）。
- `android.urlSchemes` 可选，缺省 `[]`。只有声明过的 scheme 会进 `AppControl.takePendingLinks` 队列。

## 接口

所有方法返回 Promise，失败 reject 带 `code`：`INVALID_ARGUMENT` / `UNSUPPORTED` /
`PERMISSION_DENIED` / `CANCELLED` / `FAILED` / `LOCKED_OUT`。事件用 `addListener(event, cb)`，返回
`{ remove(): Promise<void> }`。

### Clipboard
```ts
writeText({ text }) -> { ok: true }
readText() -> { text: string }
writeImage({ data, mime? }) -> { ok: true }   // data 为 base64，mime 默认 image/png
readImage() -> { data: string | null, mime: string | null }
```

### LocalNotifications
```ts
request() -> { status: 'granted'|'denied'|'prompt'|'unsupported' }
schedule({ id, title, body, at, data? }) -> { id }   // at 为 epoch ms，必须晚于当前；最多 64 条
cancel({ id }) -> { ok: true }
cancelAll() -> { ok: true }
list() -> { notifications: { id, title, body, at, data }[] }
addListener('notification', ({ id, data }) => void)
```

### SecureStorage
```ts
get({ key }) -> { value: string | null }
set({ key, value }) -> { ok: true }
remove({ key }) -> { ok: true }
clear() -> { ok: true }
```

### Network
```ts
getStatus() -> { connected, type: 'wifi'|'cellular'|'ethernet'|'none'|'unknown', metered }
addListener('change', status => void)
```

### BarcodeScanner
```ts
scan({ torch? }) -> { text, format }   // 用户取消 reject CANCELLED
```

### Biometrics
```ts
available() -> { available, kind: 'face'|'fingerprint'|'iris'|'none' }
authenticate({ reason, title?, subtitle?, cancelLabel? }) -> { success: true }
```

### AudioPlayer
```ts
load({ url, headers?, autoplay?, loop? }) -> { id }   // 只接受 https；最多 4 个实例
play({ id }) / pause({ id }) / stop({ id }) -> { ok: true }
seek({ id, positionMs }) / setVolume({ id, volume }) -> { ok: true }
getStatus({ id }) -> { state, positionMs, durationMs, error? }
addListener('status', status => void)
```

### ImagePicker
```ts
pick({ source?: 'library'|'camera', limit?: 1..9, mediaType?: 'image'|'video'|'any' })
  -> { files: { name, mime, size, data }[] }        // data 为 base64；取消返回 []
```

### Geolocation
```ts
getCurrent({ timeoutMs?, highAccuracy? }) -> { latitude, longitude, accuracy, altitude, timestamp }
watch() -> { id }
clearWatch({ id }) -> { ok: true }
addListener('position', position => void)
```

### Screen
```ts
setKeepAwake({ enabled }) -> { ok: true }
setOrientation({ orientation: 'portrait'|'landscape'|'auto' }) -> { ok: true }
setFullscreen({ enabled }) -> { ok: true }        // iOS reject UNSUPPORTED
```

### Haptics
```ts
impact({ style: 'light'|'medium'|'heavy' }) -> { ok: true }
notification({ type: 'success'|'warning'|'error' }) -> { ok: true }
vibrate({ durationMs }) -> { ok: true }
```

### PrivacyScreen
```ts
setEnabled({ enabled }) -> { ok: true }
addListener('captureChanged', ({ captured }) => void)
```

### FileSaver
```ts
save({ name, mime, data }) -> { path } | { shared: true }   // data 为 base64；取消 reject CANCELLED
```

### 核心 AppControl
```ts
getInfo() -> { appVersion, build, platform, osVersion, arch, deviceModel }
openUrl({ url }) -> { opened }     // 只允许 http/https/tel/mailto
share({ text?, url?, files? }) -> { shared }   // files 最多 10 个；桌面 reject UNSUPPORTED
takePendingLinks() -> { links: { kind: 'url', value }[] }
```

网页侧封装在 `dimension-gate/web`（`web/index.js`）：`clipboardAvailable()`、`writeClipboardText(...)`
等一一对应；插件不存在时可用性函数返回 `false`，方法抛统一错误文案。

## 各端已知限制

- **Android**
  - `LocalNotifications` 用 `AlarmManager`，未申请精确闹钟权限，到点可能被系统批量延后。
  - `AudioPlayer` 不做前台服务，App 被挂起后继续播放受系统限制。
  - `PrivacyScreen` 只有 `FLAG_SECURE`，系统不提供「正在被采集」信号，`captureChanged` 不产生事件。
  - `FileSaver` 在 API 29+ 走 MediaStore Downloads；≤28 保存时申请 `WRITE_EXTERNAL_STORAGE`。
  - `appshell.json` 的 `versionCodeBase` 会计入 `AppControl.getInfo().build` 与 Manifest 的 versionCode。
- **iOS**
  - `Haptics.vibrate` 的 `durationMs` 只做校验，系统振动不支持自定义时长。
  - `Screen.setOrientation` 通过运行时修改 `CAPBridgeViewController.supportedOrientations` 实现。
  - `PrivacyScreen` 无法阻止录屏，只能在采集时盖遮罩并上报 `captureChanged`。
  - `Clipboard.readImage` 固定返回 PNG base64；`writeImage` 的 mime 被忽略。
  - 同时启用 `push` 时，冷启动点击本地通知可能被 `PushManager` 先接管。
  - `AudioPlayer` 自定义请求头使用 `AVURLAssetHTTPHeaderFieldsKey`（AVFoundation 未公开键）。
- **桌面**
  - `Biometrics` 只在 macOS 注册（Touch ID）；Windows Hello 未实现。
  - `Screen.setOrientation` 只支持 `auto`，旋转显示 reject `UNSUPPORTED`。
  - `ImagePicker` 的 `source:'camera'` reject `UNSUPPORTED`。
  - `SecureStorage` 只在系统 `safeStorage` 真正可用且后端不是 `basic_text` 时写入；
    不可用、调用异常或后端为 `basic_text` 时拒绝写，不会以 base64 降级落盘。
    旧版写入的 base64 条目不再作为安全数据返回，只能用 `remove` / `clear` 清除。
    桌面 `safeStorage` 的强度取决于系统（macOS Keychain / Windows DPAPI / Linux 桌面密钥环），不是统一的硬件加密。
  - `Network.metered` 恒为 `false`，类型按网卡名粗略判断。
- **鸿蒙**
  - `SecureStorage` 只是应用沙箱 preferences，**不是加密存储**，不要用它保存密钥或口令。
  - `LocalNotifications` 的点击事件未回传网页；`PUBLISH_AGENT_REMINDER` 无法运行时申请。
  - `PrivacyScreen` 只发一次 `captureChanged { captured: false }`。
  - `Geolocation` 只检查权限，不主动申请；`ImagePicker` 相机来源需要全局 `camera` 权限。
  - `takePendingLinks` 恒返回空数组（未接深链）；`AudioPlayer` 无后台播放服务。
  - ArkTS 代码未在 DevEco / 真机上编译过，首次接入需跑一次 hvigor。
