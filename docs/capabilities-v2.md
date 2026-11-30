# 通用原生能力

这些能力把常见的原生需求收敛为平台原语：采集、窗口、文件、系统集成。原生层不知道业务对象；窗口里放什么、文件夹归属哪个业务对象、什么时候开始共享，全部留在网页。安全规则留在原生层，参数来自 `appshell.config.json`。

- **原生层只给原语**：采集、窗口、文件、系统集成。原生不知道「项目」「课堂」「会议」是什么；业务逻辑（窗口内容、文件夹与业务对象的对应、共享时机）全部留在网页，随热更新发布。
- **安全规则留在原生层**，不交给网页判断：文件只能在用户授权的目录里读写、脚本运行前本机确认、辅助窗口只加载本站点、推流 / 上传地址只能是配置里声明的域名。规则本身是通用的，参数来自 `appshell.config.json`。
- **同名同语义**：每个能力在桌面（Electron）、Android、iOS 用同一个插件名和方法签名；某端做不到就不暴露该插件（网页按插件是否存在降级），不做「假实现」。
- 能力组按平台裁剪；`backgroundCall`、`backgroundCamera`、`pencilDrawing` 提供通用原语，网页按插件是否存在降级。接口与实现以本仓库当前代码为准。

## 1. 能力组

| 能力组 | 插件 | 桌面 | Android | iOS | 典型用途 |
| --- | --- | --- | --- | --- | --- |
| `windows` | `Windows` | ✅ | — | — | 浮动工具栏、聊天窗、批注浮层 |
| `system` | `SystemShell` | ✅ 托盘 / 菜单 / 主窗控制 | ✅ 系统栏 | ✅ 系统栏 | 托盘、系统栏、主窗最小化 / 恢复 |
| `systemAudio` | `SystemAudio` | ✅ macOS / Windows | ✅（Android 10+ 现有实现） | — | 系统声音录制 |
| `screenCapture` | `ScreenCapture` | ✅ | ✅ | ✅（需广播扩展，见 [screen-capture.md](screen-capture.md)） | 屏幕共享、截图、回放 |
| `workspace` | `Workspace` | ✅ | — | — | 本地文件夹读写、同步、脚本 |
| `textExtract` | `TextExtract` | ✅ | — | — | 文件内容提取 |
| `backgroundCall` | `BackgroundCall` | — | ✅ 前台服务 | ✅ 音频会话 | 通用后台通话生命周期 |
| `backgroundCamera` | `BackgroundCamera` | — | — | ✅ 多任务摄像头 | 通用后台摄像头帧 |
| `pencilDrawing` | `PencilDrawing` | — | — | ✅ Scribble 协作 | 页面自绘输入 |

「—」表示该端不提供，插件不出现在 `window.appshell.plugins` / `Capacitor.Plugins` 里。能力组缺省时不会安装对应原生代码。

## 2. 接口

以下用 TypeScript 写签名；所有方法返回 Promise，事件用 `addListener(event, cb)` 订阅（与现有插件一致）。

### 2.1 `Windows`（多窗口，桌面）

辅助窗口加载**本站点**的某个路由（同一个本地同源站点、同一个登录态），由网页决定内容。

```ts
interface WindowSpec {
  id: string                       // 网页自定，如 'transcript' / 'assistant' / 'mini' / 'annotation'
  route: string                    // 本站点内路径，如 '/float/transcript'；不允许外站地址
  kind: 'floating' | 'panel' | 'overlay'
  // floating：小窗、可拖动、可贴边吸附、可选始终置顶（悬浮转写窗、迷你窗）
  // panel：普通辅助窗（助手窗、聊天窗）
  // overlay：全屏透明、始终置顶、可切换鼠标穿透（批注浮层）
  bounds?: { width: number; height: number; x?: number; y?: number; anchor?: 'bottom-right' | 'top-right' | 'center' }
  alwaysOnTop?: boolean
  rememberBounds?: boolean         // 按 id 记住上次位置
  excludeFromCapture?: boolean     // 不进屏幕采集（标注层、标注工具条）；macOS 上本应用窗口本来就不被采集
  focusable?: boolean              // 默认 true；全屏标注层用 false，需要键盘时 setFocusable
  displayId?: string               // 放到哪块显示器（ScreenCapture.listSources 的 displayId）；overlay 铺满它
  transparent?: boolean            // floating 透明背景（只显示圆角内容的工具条）
}
Windows.open(spec: WindowSpec): Promise<{ id: string }>
Windows.close({ id }): Promise<void>
Windows.setVisible({ id, visible }): Promise<void>
Windows.setBounds({ id, bounds }): Promise<void>
Windows.setIgnoreMouse({ id, ignore, forward?: boolean }): Promise<void>   // overlay 穿透
Windows.setFocusable({ id, focusable, focus?: boolean }): Promise<void>
Windows.list(): Promise<{ windows: { id; visible; bounds }[] }>
Windows.post({ to: string | 'main' | '*', message: unknown }): Promise<void>  // 窗口间整帧消息；'*' 发给其他所有窗口
Windows.capturePage({ id, rect? }): Promise<{ png: string /* base64 */ }>  // 批注存图
Windows.focus({ id }): Promise<void>                                       // 显示、还原并抢到前台
// setBounds 还可带 minWidth / minHeight / resizable（收起成一根条时不让拖）
// 事件：'message'（{ from, message }）、'closed'（{ id }）、'visibility'（{ id, visible }）、'appDeactivated'
```

**页面自绘窗口**：主窗口 `window.open('about:blank', '<窗口 id>', 'width=440,height=680,minWidth=320,minHeight=400,frame=no')`
打开一扇同进程的空白窗口，页面用 portal 把组件渲染进去（与主窗口共享状态，不用 post 同步）。外壳只认尺寸与 `frame`，
没有预加载；登记为 panel 后 `focus` / `setBounds` / `close` / `list` / `closed` 都认它，主窗口关闭时一起关。
适合「同一个组件换个窗口显示」（把同一组件放到独立窗口）；内容独立、要在主窗口不在时继续工作的用 `open({ route })`。

安全：`route` 必须以 `/` 开头且不含 `//`；辅助窗口与主窗口同源、同一套插件白名单；
overlay 只能由主窗口或 panel 窗口打开；窗口被导航到站外即关闭。

### 2.2 `SystemShell`（系统集成）

```ts
// 桌面
SystemShell.setTray({ visible: boolean; tooltip?: string;
  items: ({ id: string; label: string; enabled?: boolean } | { role: 'show' | 'quit'; label: string } | { role: 'separator' })[] }): Promise<void>
  // 有 role 项时完全按 items 排；一个都没有时在后面自动追加「显示 / 退出」
SystemShell.setMenuLabels({ labels: { about?, services?, hide?, hideOthers?, unhide?, quit?, file?, closeWindow?, edit?, undo?, redo?,
  cut?, copy?, paste?, selectAll?, view?, reload?, forceReload?, devTools?, resetZoom?, zoomIn?, zoomOut?, fullscreen?, window?, minimize? } }): Promise<void>
SystemShell.mainWindow({ action: 'show' | 'hide' | 'minimize' | 'restore' | 'focus' }): Promise<void>
SystemShell.setHideBehavior({ intercept: boolean; action?: 'hide' | 'minimize' }): Promise<void>   // 拦截关闭，先发 mainWindowWillHide 再隐藏（或改为最小化）
SystemShell.setUnloadPrompt({ message: string; detail?: string; cancelLabel: string; confirmLabel: string } | null): Promise<void> // 处理所有可信窗口的 beforeunload veto
SystemShell.preventQuit({ reason: string | null; detail?: string; cancelLabel?: string; confirmLabel?: string;
  waitMs?: number;                                                   // >0：确认后发 prepareQuit，等网页把 reason 清成 null 再退
  timeout?: { message: string; detail?: string; cancelLabel: string; confirmLabel: string } }): Promise<void>   // waitMs 超时时的对话框
SystemShell.openPrivacySettings({ pane: 'microphone' | 'screen' | 'systemAudio' | 'notifications' }): Promise<void>
// 手机
SystemShell.setSystemBars({ style: 'light' | 'dark'; hidden?: boolean; immersive?: boolean }): Promise<void>
// 事件：'trayItem'（{ id }）、'mainWindowWillHide'、'prepareQuit'
```

### 2.3 `backgroundCall` / `backgroundCamera` / `pencilDrawing`

这些能力只提供平台原语，不携带业务呼叫、参与者、上传地址或画板状态：

```ts
AppControl.openUrl({ url: string }): Promise<{ opened: boolean }>
StatusBarTheme.setScrim({ visible: boolean; color?: '#RRGGBB'; darkIcons?: boolean }): Promise<void>
BackgroundCall.permission(): Promise<{ status: 'granted' | 'prompt' | 'denied' | 'unsupported'; denials: number; platform: 'android' | 'ios'; kind: 'overlay' | 'pip' }>
BackgroundCall.requestPermission(): Promise<{ status: 'granted' | 'prompt' | 'denied' | 'unsupported'; denials: number; platform: 'android' | 'ios'; kind: 'overlay' | 'pip' }>
BackgroundCall.openSettings(): Promise<{ opened: boolean }>
BackgroundCall.setState({ state }): Promise<{ ready: boolean }>
BackgroundCall.stop(): Promise<{ stopped: true }>
BackgroundCall.addListener('action', ({ action: 'toggle-mic' | 'restore' }) => {})
BackgroundCall.addListener('error', ({ message }) => {})
BackgroundCamera.devices(): Promise<{ devices: { id: string; name: string }[] }>
BackgroundCamera.start({ request: { id: string; deviceId?: string | null } }): Promise<{ active: boolean }>
BackgroundCamera.stop({ id: string }): Promise<{ active: boolean }>
```

`BackgroundCall.setState` accepts `active`, `micOn`, `micEnabled`, `micLabel`, `avatar`, `name`, and optional `avatarColor`, `cameraId`, and `labels`. The supported label keys are `card`, `restore`, `expand`, `self`, `micOn`, `micOff`, `tooFrequent`, `switching`; unknown keys are ignored and missing keys fall back to neutral English. Android uses the labels for the overlay and microphone toasts; iOS uses the labels in its PiP rendering. `state.active === false` stops the companion. `BackgroundCamera` is iOS-only and sends frames to `window.__appshellNativeCameraFrame__`.


Android `BackgroundCall` 是带常驻通知的麦克风前台服务；iOS 使用后台音频会话与多任务摄像头 API。`PencilDrawing` 由网页向私有 WebKit handler 声明当前绘制区域，外壳只暂时挂起 Scribble。平台不支持或能力组未启用时，插件不出现，网页必须回退到浏览器实现。

### 2.4 `SystemAudio`（系统声音采集）— 桌面已实现

实现以 Android 现有的 `SystemAudioPlugin` 为准（会话 id 由网页生成，PCM 用 base64，与手机端一套网页代码）：

```ts
SystemAudio.capabilities(): Promise<{ available: boolean; reason?: 'unsupported-os' }>   // 桌面独有
SystemAudio.start({ sessionId: string }): Promise<{ started: boolean; reason?: 'unsupported' | 'busy' | 'denied' | 'cancelled' | 'failed' }>
SystemAudio.stop({ sessionId }): Promise<void>
SystemAudio.acknowledge({ sessionId, sequence }): Promise<void>   // Android 按序号释放缓冲；桌面无背压，空操作
// 事件：'data'（{ sessionId, pcm: string /* base64，16 kHz 单声道 s16le，桌面每块 100 ms */, sequence }）
//       'error'（{ sessionId, reason }）：桌面 'silent' = 连续 10 秒全是 0（多半没给系统声音授权，采集不停，只报一次）；
//       'failed' = 采集进程退出（会话结束）
```

- 能力组 `systemAudio`（桌面）。macOS 14.2+：Core Audio process tap，外壳随包带 audiotee（外壳自己的 npm 依赖，
  打进 `app.asar.unpacked/bin/`，业务仓库不再提供）；插件只在 macOS 上出现，旧系统 `capabilities()` 报 `unsupported-os`。
  新的 `start` 接替旧会话；页面整页重载 / 关闭时自动停。
- Windows：没有 PCM 插件，网页走 `getDisplayMedia`，外壳给受信任页面补 `audio: 'loopback'`（开了 `screenCapture` 时由那边的选源处理接管）。
- Android 10+：现有 `SystemAudioPlugin`（MediaProjection 音频），仍随 `recording` 提供。
- 只输出 PCM，混音留在网页。
- 权限：`Permissions.check({ names: ['systemAudio'] })`（开了能力组即可问，不进三端共用的 `permissions` 清单）。macOS 查不到也申请不了，
  支持的系统上恒为 `prompt`（第一次采集时系统自己弹）；`Permissions.openSettings({ name: 'systemAudio' })` 与 `SystemShell.openPrivacySettings({ pane: 'systemAudio' })` 打开同一页：「屏幕与系统录音」里的「仅系统录音」一栏（`Privacy_AudioCapture`，TCC 服务 kTCCServiceAudioCapture；process tap 只认这一项，勾屏幕录制不够）。

### 2.5 `ScreenCapture`（屏幕采集 / 共享 / 回放）

```ts
ScreenCapture.capabilities(): Promise<{ screens: boolean; windows: boolean; stream: ('rtmp')[]; replay: boolean }>
ScreenCapture.listSources(): Promise<{ sources: { id; kind: 'screen' | 'window'; name; thumbnail?: string }[] }>   // 桌面
ScreenCapture.snapshot({ sourceId; maxWidth? }): Promise<{ png: string }>                                       // 桌面
ScreenCapture.start(opts: {
  sourceId?: string                                   // 桌面选源；手机为整屏
  stream?: { transport: 'rtmp'; url: string; fps?: number; bitrateKbps?: number }
  lease?: { renewUrl: string; token: string; intervalSec: number }   // 原生定时续租，网页进后台也不停
  replay?: { segmentSeconds: number; uploadUrl: string }             // 本地分段存档 + 上传（断点续传）
}): Promise<{ sessionId: string }>
ScreenCapture.stop({ sessionId }): Promise<void>
ScreenCapture.state(): Promise<{ active: boolean; sessionId?: string; since?: string }>
ScreenCapture.setControls({ cursor?: boolean; controlsHeight?: number }): Promise<void>                        // 桌面共享时的光标 / 控制条
// 事件：'state'（started / stopped / error / leaseExpired）、'replay'（{ seq, uploaded }）
```

安全：`stream.url`、`lease.renewUrl`、`replay.uploadUrl` 的主机必须匹配配置 `screenCapture.allowedHosts`
（填配置中声明的域名及子域）；只采画面不采声音；每次 `start` 系统都会弹授权
（Android MediaProjection、macOS 屏幕录制权限）。

### 2.6 `Workspace`（本地工作区，桌面）— 已实现（`templates/desktop/lib/workspace.js`）

用户在系统目录选择框里选过的文件夹才能访问。原生只给文件原语与安全规则，不知道「项目」：
文件夹归哪个业务对象（`tag` 是网页自己写的不透明标签，原生不解释）、同步基线怎么比、工具调用怎么分发、
冲突副本叫什么名字、写入前要不要先读一遍，全在网页。

```ts
interface WorkspaceInfo { workspaceId: string /* 随机 UUID */; name: string /* 文件夹名，不含路径 */; tag: string | null; ignore: string[]; scriptsAllowed: boolean; createdAt: number }
Workspace.identity(): Promise<{ deviceId: string /* 本机随机标识，持久化 */; deviceName: string /* 主机名 */ }>
Workspace.pick({ tag?: string | null, ignore?: string[], title?: string }): Promise<{ workspace: WorkspaceInfo | null }>  // 取消回 null
Workspace.list(): Promise<{ workspaces: WorkspaceInfo[] }>
Workspace.release({ workspaceId }): Promise<{ released: boolean }>            // 同时清掉 state、摘要缓存，终止它的脚本
Workspace.setTag({ workspaceId, tag: string | null }): Promise<{ workspace }>
Workspace.setIgnore({ workspaceId, rules: string[] }): Promise<{ workspace }>  // 工作区自己的规则；配置的 defaultIgnore 总会加在前面
Workspace.setScriptsAllowed({ workspaceId, allowed }): Promise<{ workspace }>  // 打开弹本机确认框（用户拒绝时 scriptsAllowed 仍为 false）；关闭不确认并终止在跑的脚本
Workspace.getState({ workspaceId }): Promise<{ state: unknown | null }>       // 网页自己的键值区（同步基线等），随 release 删除
Workspace.setState({ workspaceId, state: unknown | null }): Promise<{}>       // JSON，≤ 16 MiB；null 删除

Workspace.stat({ workspaceId, path }): Promise<{ exists; isDir; size; modifiedAt }>   // 排除规则命中的当不存在
Workspace.files({ workspaceId, dir?, depth? /* 1–8 */, limit? /* 1–1000 */, cursor?, timeoutMs? }): Promise<{ entries: { path; isDir; size; modifiedAt }[]; cursor: string | null }>
Workspace.search({ workspaceId, query, regex?, caseSensitive?, glob?, limit? /* 1–200 */, timeoutMs? }): Promise<{ hits: { path; line /* 0 = 文件名匹配 */; text }[]; scannedFiles; truncated }>
Workspace.read({ workspaceId, path, encoding: 'utf8' | 'base64', maxBytes?, textOnly? }): Promise<{ content; encoding; sha256; size; modifiedAt }>
Workspace.write({ workspaceId, path, content, encoding, expectSha256: string | null, textOnly? }): Promise<{ sha256; size; created }>
  // expectSha256：null = 只许新建；字符串 = 当前内容摘要必须相同（乐观并发）。textOnly：只写纯文本文件名、不覆盖二进制内容
Workspace.remove({ workspaceId, path, expectSha256 }): Promise<{ removed: boolean }>   // 移入废纸篓；内容已变回 conflict；不存在回 false
Workspace.stats({ workspaceId }): Promise<{ fileCount; totalBytes; truncated }>
Workspace.scan({ workspaceId }): Promise<{ files: { path; sha256; size; modifiedAt }[]; tooLarge: string[]; truncated }>  // 摘要按大小 + 修改时间缓存
Workspace.upload({ workspaceId, path, sha256, url, method: 'POST' | 'PUT', headers?, formFields?: Record<string, string> | null, fileField? }): Promise<{ ok; status }>
  // 先确认文件仍是 sha256 再传；formFields 非空时走对象存储表单直传（文件放最后一个字段）
Workspace.download({ workspaceId, path, url, sha256, expectSha256: string | null, headers? }): Promise<{ sha256; size }>
  // 下载内容摘要必须等于 sha256；写前本地当前摘要必须等于 expectSha256（null = 本地不应存在）
Workspace.run({ workspaceId, runId, interpreter: 'python' | 'node' | 'shell', script, args: string[], timeoutMs /* 1–600000 */ }): Promise<{ exitCode; stdout; stderr; truncated; timedOut; durationMs }>
Workspace.cancel({ runId }): Promise<{ cancelled: boolean }>                   // 被取消的 run 以 [cancelled] 拒绝
```

失败时 Promise 以 Error 拒绝，`message` 形如 `[code] 说明`（contextBridge 只保留 message）。code：
`invalid_argument`、`path_outside`、`not_found`、`unknown_workspace`（没授权或已释放）、`unavailable`（文件夹已不在）、
`too_large`、`unsupported_format`、`conflict`、`scripts_disabled`、`permission_denied`、`timeout`、`cancelled`、
`host_not_allowed`、`network`、`busy`（目录选择框已打开 / 并发脚本已满）、`internal`。

安全规则（原生层，网页改不掉）：

- 路径一律是相对工作区根的 POSIX 路径（拒绝 `..`、绝对路径、盘符、反斜杠、NUL、空段）；realpath 后必须仍在根目录的 realpath 之内；
  遍历不进符号链接目录，跳过指向根外的链接；只认普通文件与目录（FIFO、设备文件一律不碰）。
- 配置 `workspace.defaultIgnore` + 工作区规则（gitignore 子集）命中的路径不列出、不搜索、不读不写不传。
- 写入 / 写回同目录临时文件 + rename；删除只进废纸篓；都带期望摘要。单文件上限 25 MiB。
- `upload` / `download` 只接受不带凭据的 https，主机必须是 `workspace.allowedHosts` 里的域名或其子域，且不跟随重定向；令牌不进主进程（签名地址由网页向自己的后端要）。
- 脚本：只接受「解释器 + 工作区内的脚本文件 + 参数」，扩展名与解释器必须相符，参数逐个原样传递、不经 shell；
  工作目录是工作区根；Node 脚本用 Electron `utilityProcess`（正式包关掉了 runAsNode），Python / Shell 用系统解释器；
  超时或取消先 SIGTERM（posix 上是整个进程组）、3 秒后 SIGKILL；两路输出各最多 64 KiB；同时最多 4 个。
- 没有 `runOutput` / `runExit` 事件：`run` 结束时一次性回结果（与设备工具调用的语义一致；需要流式输出时再加）。

### 2.7 `TextExtract`（文本提取，桌面）— 已实现（`templates/desktop/lib/textExtract.js`，需同时启用 `workspace`）

```ts
TextExtract.fromWorkspace({ workspaceId, path, offset? /* Unicode 字符 */, maxChars /* 1–1000000 */, timeoutMs? }):
  Promise<{ text; offset; totalChars; nextOffset /* -1 = 读完 */; extracted /* 来自 Office 正文 */; format: 'text' | 'docx' | 'pptx'; sha256; size; modifiedAt }>
```

纯文本按 UTF-8（去 BOM）；docx / pptx 解 zip 取正文（防 zip 炸弹：单条目 64 MiB、合计 128 MiB）；
PDF、xlsx、旧版 doc / ppt 与二进制回 `unsupported_format`（不做假实现）。路径与排除规则同 `Workspace`。
### 2.8 `RecordingLocalFile`（录音原件本地文件库）— 桌面已实现

与 Android 的 `RecordingLocalFile` 同名，`begin / append / finalizeRecording / discard` 语义一致（手机端把原件导出到「文稿」）；
桌面上它是录音的主存储：用户可见、可自选的目录，边录边写（每块 fsync），崩溃后下次启动把 `.part` 扶正，带索引与本机回放。
业务字段（标题、归属账号、上传状态……）全部放在 `metadata`，外壳原样保存、不解释。

```ts
RecordingLocalFile.getSettings(): Promise<{ directory; defaultDirectory }>
RecordingLocalFile.chooseDirectory({ title? }): Promise<{ directory; defaultDirectory; changed: boolean }>   // 系统目录选择框
RecordingLocalFile.begin({ filename, mimeType, metadata? }): Promise<{ id; filename; mimeType }>      // filename 只取扩展名
RecordingLocalFile.append({ id, data: Uint8Array | ArrayBuffer | base64 }): Promise<{ ok }>            // fsync 后才返回；写失败抛错，这一块保留待重试
RecordingLocalFile.finalizeRecording({ id, metadata? }): Promise<{ recording: Recording | null; path: string | null }>   // 空录音删文件回 null；重复调用幂等
RecordingLocalFile.discard({ id }): Promise<{ ok }>
RecordingLocalFile.list(): Promise<{ recordings: Recording[]; active: … }>     // 不校验文件，便宜
RecordingLocalFile.get({ id }) / read({ id })                                   // 校验 size + sha256；改了名的按指纹认回；read 带 data
RecordingLocalFile.update({ id, metadata }): Promise<{ ok }>                    // 浅合并，null 删键；正在录的也能改
RecordingLocalFile.remove({ id }): Promise<{ ok }>                              // 删文件与条目（只删索引里那条路径）
RecordingLocalFile.playbackUrl({ id }): Promise<{ url: string | null }>         // 本地站点同源地址 /__appshell/recording-files/<id>，支持 Range
// Recording = { id, filename, mimeType, size, sha256, createdAt, metadata }
```

- 默认目录来自 `desktop.recordingDirectory`（相对「文稿」）。索引在 userData 的 `recording-storage.json`，索引格式在升级后保持可读
  （外壳字段之外的键平铺即 metadata）。自选目录、崩溃留下的 `.part` 在下次启动时恢复。
- 退出确认：本进程开了还没收尾的录音与 `NativeRecorder` 一样会拦一次退出。
- 上传：`BackgroundUpload.enqueue({ file: { recordingId } })` 按索引校验后直接读这个文件（不在数据目录内也可以）。

### 2.9 `BackgroundUpload` 的桌面补充

- `multipart: { fields, fileField, filename, contentType }`：对象存储表单直传（OSS / S3 PostObject）——字段在前、文件段最后，长度精确（签名策略不收 chunked），
  不产生 Origin，大文件不进渲染进程内存。此时不要在 `headers` 里写 Content-Type。
- `maxAttempts`（1..8，缺省 8）：业务自己管重试时给 1，失败直接回终态（带 `status`）。
- `file: { recordingId }`（见 §2.8）；`file: { file: File }`：页面里选中的真实文件，预加载就地解析本机路径，路径不回给页面（内存里构造的 File 没有路径，改传 `data`）。
  `file.data` 桌面也收 `Uint8Array`。页面直接给的路径仍只能在数据目录内。
- 连接上 10 分钟没有进展按暂时性错误处理。

## 3. 配置

```jsonc
"capabilities": ["recording", "windows", "system", "systemAudio", "workspace", "textExtract", ...],
"screenCapture": { "allowedHosts": ["stream.example.com"] },        // 开了 screenCapture 必填，否则 null
"android": {
  "versionCode": 2,
  "versionCodeBase": 1000000                         // 可选；最终 versionCode = base + versionCode
},
"ios": {
  "requiresFullScreen": false,                       // 可选，写入 UIRequiresFullScreen
  "localizations": ["en", "zh-Hans"],               // 可选，写入 Xcode / Info.plist locale 元数据
  "keyboardScrollLock": false                        // 可选，启用通用键盘 / iPad 视口修正
},
"strings": {
  "backgroundCallNotificationChannel": "Call",     // backgroundCall 可选；缺省使用通用英文文案
  "backgroundCallNotificationTitle": "Call in progress",
  "backgroundCallNotificationText": "Call is active in the background"
},
"workspace": {                                                 // 开了 workspace 必填，否则 null
  "allowedHosts": ["example.com"],                               // upload / download 允许的域名（含子域）
  "defaultIgnore": [".git/", "node_modules/", "*.env"],           // 每个工作区都生效的排除规则
  "legacyImport": null                                            // 旧外壳扩展记录的一次性迁移，见 config.md
}
```

权限声明沿用 `permissions`，新增 `screen`（macOS 屏幕录制 / Android 前台服务类型 mediaProjection）与 `systemAudio`。

## 4. 集成边界

能力组是可选编译的：没有启用的平台不会出现对应插件，网页应按插件是否存在降级。文件、脚本、窗口导航和上传地址的约束由原生层执行；业务字段、状态和重试策略留在网页。模板原生代码变更后需要重新生成并构建安装包，网页热更新不能修改已安装壳的权限、音频会话或恢复逻辑。

桌面 `RecordingLocalFile` 的索引、`Workspace` 的授权目录与 `ScreenCapture` 的租约都由外壳持久化；卸载或清除数据会丢失这些本机状态。各平台的实际运行验证需要对应工具链与设备，不能由 Node 单测代替。
