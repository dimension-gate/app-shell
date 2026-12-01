export function shellPlatform(): 'ios' | 'android' | 'desktop' | 'harmony' | 'miniprogram' | 'web'
/** Open an http(s) URL in the platform browser; false means no native shell. */
export function openUrl(url: string): Promise<boolean>
/** Set or clear a native status-bar scrim; false means the plugin is unavailable. */
export function setStatusBarScrim(options: { visible?: boolean; enabled?: boolean; color?: string }): Promise<boolean>

/** 小程序 web-view 页面声明分享卡片（宿主页在转发时读取）；不在小程序或 JSSDK 未就绪时返回 false。 */
export function setMiniProgramShare(share: { title: string; path: string; imageUrl: string | null } | null): boolean

/** 打开 miniprogram.actions 启用的通用原生页（大图预览 / 复制文本 / 朋友圈卡片）；不在小程序或 JSSDK 未就绪时返回 false。 */
export function openMiniProgramAction(action: 'previewImage' | 'copyText', value: string): boolean
export function openMiniProgramAction(action: 'shareTimeline', card: { title: string; path: string; imageUrl: string | null }): boolean

export interface HarmonyShellInfo {
  protocolVersion: 1
  platform: 'harmony'
  id: string
  name: string
  appVersion: string
  build: number
  siteOrigin: string
  environment: string
  plugins: readonly ('App' | 'Permissions' | 'WebRecording' | 'Clipboard' | 'LocalNotifications' | 'SecureStorage'
    | 'Network' | 'AudioPlayer' | 'ImagePicker' | 'Geolocation' | 'Screen' | 'PrivacyScreen' | 'FileSaver')[]
}
/** Synchronous, origin-validated host identity; undefined outside the trusted Harmony main frame. */
export function harmonyShellInfo(): HarmonyShellInfo | undefined
/** WebRecording manages Web capture leases, not native PCM recording. */
export function webRecordingAvailable(): boolean
export function setWebRecordingState(state: { active: boolean; finishing: boolean }): Promise<void>
export interface WebRecordingInterruption { reason: string }
export function onWebRecordingInterrupted(listener: (event: WebRecordingInterruption) => void): Promise<{ remove(): Promise<void> }>

export interface NativeRecorderChunk {
  seq: number
  sampleRate: number
  /** 峰值电平 0..1 */
  level: number
  /** 16 位单声道 PCM */
  pcm: Int16Array
}

export interface NativeRecorderState {
  state: 'recording' | 'paused' | 'interrupted' | 'idle'
  reason: string
  sessionId?: string
  lastSeq?: number
}

export interface NativeRecordingSummary {
  sessionId: string
  filePath: string
  durationMs: number
  lastSeq: number
  interruptions: number
}

export interface NativeRecordingSessionInfo {
  sessionId: string
  label: string
  state: string
  lastSeq: number
  sampleRate: number
  startedAt: string
  durationMs: number
  interruptions: number
  filePath: string
  active: boolean
}

export interface NativeRecordingController {
  readonly sessionId: string
  readonly deliveredSeq: number
  pause(): Promise<unknown>
  resume(): Promise<unknown>
  stop(): Promise<NativeRecordingSummary>
  setInput(inputId?: string): Promise<{ inputs: NativeInput[] }>
}

export interface NativeInput {
  id: string
  type: 'builtin' | 'bluetooth' | 'wired' | 'usb' | 'other'
  name: string
  active: boolean
}
export function listNativeInputs(): Promise<NativeInput[]>
export function onNativeInputsChanged(callback: (inputs: NativeInput[]) => void): Promise<() => void>

export function nativeRecorderAvailable(): boolean
export function startNativeRecording(options: {
  sampleRate: 8000 | 16000 | 24000 | 48000
  chunkMs: number
  label?: string
  /** listNativeInputs() 返回的 id；不传则用系统默认麦克风 */
  inputId?: string
  onChunk(chunk: NativeRecorderChunk): void | Promise<void>
  onState?(state: NativeRecorderState): void
}): Promise<NativeRecordingController>
export function listNativeRecordings(): Promise<NativeRecordingSessionInfo[]>
export function recoverNativeRecording(sessionId: string, onChunk: (chunk: NativeRecorderChunk) => void | Promise<void>): Promise<number>
export function discardNativeRecording(sessionId: string): Promise<void>

export type ShellPermissionName = 'microphone' | 'camera' | 'notifications' | 'photos' | 'location'
export type ShellPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported'
export function shellPermissions(): {
  check(names: ShellPermissionName[]): Promise<Partial<Record<ShellPermissionName, ShellPermissionState>>>
  request(names: ShellPermissionName[]): Promise<Partial<Record<ShellPermissionName, ShellPermissionState>>>
  openSettings(): Promise<void>
} | undefined

export interface BackgroundUploadRecord {
  id: string
  method: 'PUT' | 'POST'
  label: string
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  sent: number
  total: number
  attempts: number
  status?: number
  error?: string
  responseHeaders: Record<string, string>
  createdAt: string
  finishedAt?: string
}
export function backgroundUploadAvailable(): boolean
export function enqueueBackgroundUpload(options: {
  id?: string
  url: string
  method: 'PUT' | 'POST'
  /** 必须包含 Content-Type */
  headers: Record<string, string>
  file: { path: string } | { data: string }
  label?: string
}): Promise<BackgroundUploadRecord>
export function listBackgroundUploads(): Promise<BackgroundUploadRecord[]>
export function cancelBackgroundUpload(id: string): Promise<BackgroundUploadRecord>
export function removeBackgroundUpload(id: string): Promise<void>
export function onBackgroundUpload(handlers: {
  onProgress?(event: { id: string; sent: number; total: number }): void
  onState?(record: BackgroundUploadRecord): void
}): Promise<() => void>
export function waitForBackgroundUpload(id: string, options?: { pollMs?: number }): Promise<BackgroundUploadRecord>

export interface PushToken { provider: 'jpush' | 'getui' | 'apns'; token: string; environment?: 'development' | 'production' }
export interface PushNotification { id: string; title: string; body: string; data: Record<string, unknown> }
export function pushAvailable(): boolean
export function registerPush(): Promise<PushToken>
export function getPushToken(): Promise<Partial<PushToken>>
export function unregisterPush(): Promise<void>
export function takeLaunchNotification(): Promise<PushNotification | null>
export function clearNotifications(): Promise<void>
export function setBadge(count: number): Promise<void>
export function onPush(handlers: {
  onToken?(token: PushToken): void
  onReceived?(notification: PushNotification): void
  onOpened?(notification: PushNotification): void
  /** Android 透传消息（极光 / 个推，不弹通知） */
  onMessage?(message: PushNotification): void
}): Promise<() => void>

export type ScreenCaptureState = 'requesting' | 'sharing' | 'stopped' | 'failed' | 'denied'
export interface ScreenCaptureCapabilities {
  platform: 'ios' | 'android' | 'desktop'
  screens: boolean
  windows: boolean
  /** 原生推流协议；空数组 = 由页面自己采集（桌面） */
  stream: 'rtmps'[]
  replay: boolean
  /** 桌面 macOS 屏幕录制授权：granted / denied / not-determined / restricted */
  permission?: string
}
export interface ScreenCaptureStart {
  stream: { url: string }
  lease: { renewUrl: string; publisherId: string; token: string; expiresAt: string }
  replay?: { uploadUrl: string; serverNow: string }
}
export interface ScreenSource {
  id: string
  kind: 'screen' | 'window'
  name: string
  displayId?: string
  bounds?: { x: number; y: number; width: number; height: number }
  scaleFactor?: number
  primary?: boolean
  thumbnail?: string
  icon?: string
}
export function screenCaptureAvailable(): boolean
export function screenCaptureCapabilities(): Promise<ScreenCaptureCapabilities | null>
export function startScreenCapture(options: ScreenCaptureStart): Promise<{ state: ScreenCaptureState }>
export function stopScreenCapture(): Promise<{ state: ScreenCaptureState }>
export function screenCaptureState(): Promise<{ state: ScreenCaptureState }>
export function onScreenCaptureState(callback: (state: ScreenCaptureState) => void): Promise<() => void>
export function listScreenSources(options?: { types?: ('screen' | 'window')[]; thumbnailWidth?: number; icons?: boolean }): Promise<ScreenSource[]>
export function snapshotScreenSource(sourceId: string, options?: { maxWidth?: number; quality?: number }): Promise<{ image: string; width: number; height: number }>
export function captureScreenSource(sourceId: string, constraints?: DisplayMediaStreamOptions): Promise<MediaStream>

// ─── 插件类型（只有类型，没有运行时导出）────────────────────────────
// 桌面：window.appshell.plugins.*；iOS / Android：Capacitor.Plugins.*。插件只在启用了对应能力组的壳里出现，调用前先判断存在。
// 桌面新增的插件按桌面形状声明，Android 同名插件的差异写在注释里；只在手机端的插件，某一端独有的方法标为可选。

export interface PluginListenerHandle { remove(): Promise<void> }

// ─── Workspace / TextExtract（桌面，能力组 workspace / textExtract）──────

/** 失败时 Error.message 形如「[code] 说明」。 */
export type WorkspaceErrorCode =
  | 'invalid_argument' | 'path_outside' | 'not_found' | 'unknown_workspace' | 'unavailable' | 'too_large'
  | 'unsupported_format' | 'conflict' | 'scripts_disabled' | 'permission_denied' | 'timeout' | 'cancelled'
  | 'host_not_allowed' | 'network' | 'busy' | 'internal'

export interface WorkspaceInfo {
  /** 随机 UUID */
  workspaceId: string
  /** 文件夹名，不含路径 */
  name: string
  /** 网页自己写的不透明标签 */
  tag: string | null
  ignore: string[]
  scriptsAllowed: boolean
  /** 毫秒时间戳 */
  createdAt: number
}
export interface WorkspaceTarget { workspaceId: string }
export type WorkspaceEncoding = 'utf8' | 'base64'
/** 路径一律是相对工作区根的 POSIX 路径；modifiedAt 为毫秒 */
export interface WorkspaceEntry { path: string; isDir: boolean; size: number; modifiedAt: number }
export interface WorkspaceStat { exists: boolean; isDir: boolean; size: number; modifiedAt: number }
export interface WorkspaceSearchHit {
  path: string
  /** 0 = 文件名匹配 */
  line: number
  text: string
}
export interface WorkspaceReadResult { content: string; encoding: WorkspaceEncoding; sha256: string; size: number; modifiedAt: number }
export interface WorkspaceScanFile { path: string; sha256: string; size: number; modifiedAt: number }
export interface WorkspaceRunResult { exitCode: number; stdout: string; stderr: string; truncated: boolean; timedOut: boolean; durationMs: number }

export interface WorkspacePlugin {
  identity(): Promise<{ deviceId: string; deviceName: string }>
  /** 弹系统目录选择框；取消回 workspace: null */
  pick(options?: { tag?: string | null; ignore?: string[]; title?: string }): Promise<{ workspace: WorkspaceInfo | null }>
  list(): Promise<{ workspaces: WorkspaceInfo[] }>
  /** 同时清掉 state、摘要缓存，终止它的脚本 */
  release(options: WorkspaceTarget): Promise<{ released: boolean }>
  setTag(options: WorkspaceTarget & { tag: string | null }): Promise<{ workspace: WorkspaceInfo }>
  setIgnore(options: WorkspaceTarget & { rules: string[] }): Promise<{ workspace: WorkspaceInfo }>
  /** 打开要用户在本机确认，拒绝时回的 scriptsAllowed 仍为 false */
  setScriptsAllowed(options: WorkspaceTarget & { allowed: boolean }): Promise<{ workspace: WorkspaceInfo }>
  /** 没写过为 null */
  getState(options: WorkspaceTarget): Promise<{ state: unknown }>
  /** JSON，≤ 16 MiB；null 删除 */
  setState(options: WorkspaceTarget & { state: unknown }): Promise<Record<string, never>>
  stat(options: WorkspaceTarget & { path: string }): Promise<WorkspaceStat>
  /** depth 1–8，limit 1–1000 */
  files(options: WorkspaceTarget & { dir?: string; depth?: number; limit?: number; cursor?: string | null; timeoutMs?: number }): Promise<{ entries: WorkspaceEntry[]; cursor: string | null }>
  /** limit 1–200 */
  search(options: WorkspaceTarget & { query: string; regex?: boolean; caseSensitive?: boolean; glob?: string | null; limit?: number; timeoutMs?: number }): Promise<{ hits: WorkspaceSearchHit[]; scannedFiles: number; truncated: boolean }>
  read(options: WorkspaceTarget & { path: string; encoding: WorkspaceEncoding; maxBytes?: number; textOnly?: boolean }): Promise<WorkspaceReadResult>
  /** expectSha256：null = 只许新建；字符串 = 当前内容摘要必须相同 */
  write(options: WorkspaceTarget & { path: string; content: string; encoding: WorkspaceEncoding; expectSha256: string | null; textOnly?: boolean }): Promise<{ sha256: string; size: number; created: boolean }>
  /** 移入废纸篓；内容已变回 conflict，不存在回 removed: false */
  remove(options: WorkspaceTarget & { path: string; expectSha256: string }): Promise<{ removed: boolean }>
  stats(options: WorkspaceTarget): Promise<{ fileCount: number; totalBytes: number; truncated: boolean }>
  scan(options: WorkspaceTarget): Promise<{ files: WorkspaceScanFile[]; tooLarge: string[]; truncated: boolean }>
  /** formFields 非空时走对象存储表单直传（只能 POST，fileField 缺省 'file'） */
  upload(options: WorkspaceTarget & {
    path: string; sha256: string; url: string; method: 'POST' | 'PUT'
    headers?: Record<string, string> | null; formFields?: Record<string, string> | null; fileField?: string
  }): Promise<{ ok: boolean; status: number }>
  /** 下载内容摘要必须等于 sha256；本地当前摘要必须等于 expectSha256（null = 本地不应存在） */
  download(options: WorkspaceTarget & { path: string; url: string; sha256: string; expectSha256: string | null; headers?: Record<string, string> | null }): Promise<{ sha256: string; size: number }>
  /** timeoutMs 1–600000；被 cancel 的 run 以 [cancelled] 拒绝 */
  run(options: WorkspaceTarget & { runId: string; interpreter: 'python' | 'node' | 'shell'; script: string; args: string[]; timeoutMs: number }): Promise<WorkspaceRunResult>
  cancel(options: { runId: string }): Promise<{ cancelled: boolean }>
}

export interface TextExtractResult {
  text: string
  /** Unicode 字符偏移 */
  offset: number
  totalChars: number
  /** -1 = 读完 */
  nextOffset: number
  /** 来自 Office 正文（不是原文） */
  extracted: boolean
  format: 'text' | 'docx' | 'pptx'
  sha256: string
  size: number
  modifiedAt: number
}
export interface TextExtractPlugin {
  /** maxChars 1–1000000；PDF / xlsx / 二进制回 [unsupported_format] */
  fromWorkspace(options: WorkspaceTarget & { path: string; offset?: number; maxChars: number; timeoutMs?: number }): Promise<TextExtractResult>
}

// ─── SystemAudio（桌面 macOS 14.2+，能力组 systemAudio；Android 随 recording）──

/** 桌面只会回 unsupported / failed；Android 另有 busy / denied / cancelled */
export type SystemAudioStartFailure = 'unsupported' | 'busy' | 'denied' | 'cancelled' | 'failed'
export interface SystemAudioData {
  sessionId: string
  /** base64，16 kHz 单声道 s16le；桌面每块 100 ms */
  pcm: string
  sequence: number
}
export interface SystemAudioError {
  sessionId: string
  /** 桌面：silent（连续 10 秒全 0，采集不停，只报一次）/ failed（采集结束）；Android 另有 busy / interrupted 等 */
  reason: 'silent' | 'failed' | (string & {})
}
export interface SystemAudioPlugin {
  /** 只有桌面有 */
  capabilities(): Promise<{ available: boolean; reason?: 'unsupported-os' }>
  /** sessionId 由网页生成（[A-Za-z0-9_-]{1,100}）；新的 start 接替旧会话。captureReadyMs 只有 Android 有 */
  start(options: { sessionId: string }): Promise<{ started: boolean; reason?: SystemAudioStartFailure; captureReadyMs?: number }>
  stop(options: { sessionId: string }): Promise<void>
  /** Android 按序号释放缓冲；桌面空操作 */
  acknowledge(options: { sessionId: string; sequence: number }): Promise<void>
  addListener(event: 'data', callback: (event: SystemAudioData) => void): Promise<PluginListenerHandle>
  addListener(event: 'error', callback: (event: SystemAudioError) => void): Promise<PluginListenerHandle>
}

// ─── RecordingLocalFile（桌面随 recording）────────────────────────────

/** 已收尾的录音；业务字段平铺在 metadata（外壳原样保存，不能用 id / filename / filePath / partPath / mimeType / size / sha256 / createdAt） */
export interface LocalRecording {
  id: string
  filename: string
  mimeType: string
  size: number
  /** 小写十六进制；索引里没有有效摘要时为 null */
  sha256: string | null
  /** ISO 时间 */
  createdAt: string | null
  metadata: Record<string, unknown>
}
/** 本进程正在录、还没收尾的那条 */
export type ActiveLocalRecording = Omit<LocalRecording, 'size' | 'sha256'>

/**
 * 桌面的录音原件库（用户可自选目录，边录边写）。Android 同名插件只有 begin / append / finalizeRecording / discard：
 * begin 回 { id: string | null }、append 只收 base64、finalizeRecording 回 { path: string | null }（相对「文稿」）、discard 回 {}。
 */
export interface RecordingLocalFilePlugin {
  getSettings(): Promise<{ directory: string; defaultDirectory: string }>
  /** 系统目录选择框 */
  chooseDirectory(options?: { title?: string }): Promise<{ directory: string; defaultDirectory: string; changed: boolean }>
  /** filename 只贡献扩展名；mimeType 缺省按扩展名猜 */
  begin(options?: { filename?: string; mimeType?: string; metadata?: Record<string, unknown> }): Promise<{ id: string; filename: string; mimeType: string }>
  /** fsync 后才返回；id 不是正在录的回 ok: false */
  append(options: { id: string; data: Uint8Array | ArrayBuffer | string }): Promise<{ ok: boolean }>
  /** 空录音删文件回 null；重复调用幂等。path 是本机绝对路径 */
  finalizeRecording(options: { id: string; metadata?: Record<string, unknown> }): Promise<{ recording: LocalRecording | null; path: string | null }>
  discard(options: { id: string }): Promise<{ ok: boolean }>
  /** 不校验文件 */
  list(): Promise<{ recordings: LocalRecording[]; active: ActiveLocalRecording[] }>
  /** 校验 size + sha256；文件没了 / 被改了回 null */
  get(options: { id: string }): Promise<{ recording: LocalRecording | null }>
  read(options: { id: string }): Promise<{ recording: LocalRecording; data: Uint8Array } | { recording: null; data?: undefined }>
  /** 浅合并，值为 null 删键；正在录的也能改 */
  update(options: { id: string; metadata: Record<string, unknown> }): Promise<{ ok: boolean }>
  remove(options: { id: string }): Promise<{ ok: boolean }>
  /** 本地站点同源路径 /__appshell/recording-files/<id>，支持 Range */
  playbackUrl(options: { id: string }): Promise<{ url: string | null }>
}

// ─── BackgroundUpload（完整插件；桌面补充见注释）──────────────────────────

/**
 * { path }：App 数据目录内的文件；{ data }：≤ 10 MiB，手机端只收 base64 字符串。
 * 桌面另收 { recordingId }（RecordingLocalFile 的录音）与 { file: File }（页面里选中的真实文件，内存里构造的 File 没有路径）。
 */
export type BackgroundUploadSource =
  | { path: string }
  | { data: string | Uint8Array | ArrayBuffer }
  | { recordingId: string }
  | { file: File }
/** 对象存储表单直传（OSS / S3 PostObject）：字段在前、文件段最后 */
export interface BackgroundUploadMultipart { fields: Record<string, string>; fileField: string; filename: string; contentType: string }
export interface BackgroundUploadEnqueueOptions {
  id?: string
  url: string
  method: 'PUT' | 'POST'
  /** 非 multipart 时必须含 Content-Type；multipart 时不要写 Content-Type */
  headers?: Record<string, string>
  file: BackgroundUploadSource
  label?: string
  /** 桌面：表单直传，只能 POST */
  multipart?: BackgroundUploadMultipart
  /** 桌面：1–8，缺省 8；业务自己管重试时给 1 */
  maxAttempts?: number
}
export interface BackgroundUploadPlugin {
  enqueue(options: BackgroundUploadEnqueueOptions): Promise<BackgroundUploadRecord>
  get(options: { id: string }): Promise<BackgroundUploadRecord>
  list(): Promise<{ uploads: BackgroundUploadRecord[] }>
  cancel(options: { id: string }): Promise<BackgroundUploadRecord>
  /** 只能删终态的记录 */
  remove(options: { id: string }): Promise<void>
  addListener(event: 'progress', callback: (event: { id: string; sent: number; total: number }) => void): Promise<PluginListenerHandle>
  addListener(event: 'state', callback: (record: BackgroundUploadRecord) => void): Promise<PluginListenerHandle>
}

// ─── Permissions / App（桌面）────────────────────────────────────────

/** 桌面 Permissions 另认 systemAudio（开了 systemAudio 能力组即可问；macOS 支持的系统上恒为 prompt） */
export type DesktopPermissionName = ShellPermissionName | 'systemAudio'
export interface PermissionsPlugin {
  /** 只回答 appshell.config.json 声明过的权限，未声明的名字直接拒绝 */
  check(options: { names: DesktopPermissionName[] }): Promise<Partial<Record<DesktopPermissionName, ShellPermissionState>>>
  request(options: { names: DesktopPermissionName[] }): Promise<Partial<Record<DesktopPermissionName, ShellPermissionState>>>
  /** 桌面可带 name 打开对应隐私设置页（systemAudio →「屏幕与系统录音」里的「仅系统录音」，与 SystemShell.openPrivacySettings 的 systemAudio 同一页）；手机端打开 App 设置 */
  openSettings(options?: { name?: DesktopPermissionName }): Promise<void>
}

/** window.appshell.info：主进程经启动参数给的运行信息，同步可读 */
export interface DesktopShellInfo {
  appVersion: string
  environment: string
  /** 公网站点地址（分享链接、OAuth 回调用；页面自己的 origin 是本地站点） */
  publicOrigin: string
  arch: string
  /** 内核版本（os.release()） */
  osVersion: string
  /** 系统版本，如 macOS 的 14.5 */
  systemVersion: string
}
export interface DesktopAppInfo {
  appName: string
  appId: string
  version: string
  environment: string
  /** process.platform */
  platform: string
  arch: string
  capabilities: string[]
  publicOrigin: string
  osVersion: string
  systemVersion: string
}
/** 桌面的 App 插件（Harmony 的 App 见 harmonyShellInfo；iOS / Android 没有） */
export interface AppPlugin {
  getInfo(): Promise<DesktopAppInfo>
  /** 启动以来收到、还没取走的深链（含冷启动那一条），取走即清空 */
  takeUrls(): Promise<{ urls: string[] }>
  addListener(event: 'url', callback: (event: { url: string }) => void): Promise<PluginListenerHandle>
}

// ─── Windows（桌面，能力组 windows）──────────────────────────────────

export interface WindowBounds { x: number; y: number; width: number; height: number }
export type WindowKind = 'floating' | 'panel' | 'overlay'
export interface WindowSpec {
  /** 小写字母开头、只含 [a-z0-9-]，≤ 32 个字符，不能是 main */
  id: string
  /** 本站点路径，如 '/float/transcript' */
  route: string
  /** overlay 只能由主窗口或 panel 打开 */
  kind: WindowKind
  /** floating / panel 必填（32–4000）；overlay 铺满显示器 */
  bounds?: { width: number; height: number; x?: number; y?: number; anchor?: 'bottom-right' | 'top-right' | 'center' }
  alwaysOnTop?: boolean
  /** 按 id 记住上次位置 */
  rememberBounds?: boolean
  /** 不进屏幕采集 */
  excludeFromCapture?: boolean
  /** 默认 true */
  focusable?: boolean
  /** ScreenSource.displayId */
  displayId?: string
  /** 只对 floating 有效（overlay 总是透明） */
  transparent?: boolean
}
export interface WindowsPlugin {
  /** 当前窗口的 id：主窗口是 'main' */
  self(): Promise<{ id: string }>
  /** 已开着就换路由并带到前面 */
  open(spec: WindowSpec): Promise<{ id: string }>
  close(options: { id: string }): Promise<void>
  /** 显示、还原并抢到前台（含页面 window.open('about:blank', id) 自绘的窗口） */
  focus(options: { id: string }): Promise<void>
  setVisible(options: { id: string; visible: boolean }): Promise<void>
  /** minWidth / minHeight 0–4000，先于尺寸生效 */
  setBounds(options: { id: string; bounds?: Partial<WindowBounds>; minWidth?: number; minHeight?: number; resizable?: boolean }): Promise<void>
  /** overlay 鼠标穿透 */
  setIgnoreMouse(options: { id: string; ignore: boolean; forward?: boolean }): Promise<void>
  setFocusable(options: { id: string; focusable: boolean; focus?: boolean }): Promise<void>
  /** 辅助窗口（不含主窗口） */
  list(): Promise<{ windows: { id: string; visible: boolean; bounds: WindowBounds }[] }>
  /** to：窗口 id、'main'，或 '*'（发给其他所有窗口） */
  post(options: { to: string; message: unknown }): Promise<void>
  /** png 为 base64 */
  capturePage(options: { id: string; rect?: WindowBounds }): Promise<{ png: string }>
  addListener(event: 'message', callback: (event: { from: string; message: unknown }) => void): Promise<PluginListenerHandle>
  addListener(event: 'closed', callback: (event: { id: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'visibility', callback: (event: { id: string; visible: boolean }) => void): Promise<PluginListenerHandle>
  /** 整个应用失去焦点 */
  addListener(event: 'appDeactivated', callback: (event: Record<string, never>) => void): Promise<PluginListenerHandle>
}

// ─── SystemShell（桌面，能力组 system）───────────────────────────────

/** id：小写字母开头、[a-z0-9-]，≤ 32；label ≤ 40。role 项由外壳处理（show 显示主窗口、quit 退出） */
export type TrayMenuItem =
  | { id: string; label: string; enabled?: boolean }
  | { role: 'show' | 'quit'; label: string }
  | { role: 'separator' }
export type MenuLabelKey =
  | 'about' | 'services' | 'hide' | 'hideOthers' | 'unhide' | 'quit'
  | 'file' | 'closeWindow'
  | 'edit' | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'
  | 'view' | 'reload' | 'forceReload' | 'devTools' | 'resetZoom' | 'zoomIn' | 'zoomOut' | 'fullscreen'
  | 'window' | 'minimize'
export interface QuitGuard {
  /** ≤ 80 个字符 */
  reason: string
  detail?: string
  cancelLabel?: string
  confirmLabel?: string
  /** 0–30000；> 0 时确认后发 prepareQuit，等网页把 reason 清成 null 再退 */
  waitMs?: number
  /** waitMs > 0 时必填：超时的对话框 */
  timeout?: { message: string; detail?: string; cancelLabel: string; confirmLabel: string }
}
export interface SystemShellPlugin {
  /** 一个 role 项都没有时，外壳在后面追加「显示 / 退出」；最多 20 项 */
  setTray(options: { visible: boolean; tooltip?: string; items?: TrayMenuItem[] }): Promise<void>
  /** 应用菜单文字（每条 1–60 个字符）；没给的项用系统语言 */
  setMenuLabels(options: { labels: Partial<Record<MenuLabelKey, string>> }): Promise<void>
  mainWindow(options: { action: 'show' | 'hide' | 'minimize' | 'restore' | 'focus' }): Promise<void>
  /** 拦截关闭：先发 mainWindowWillHide 再隐藏（或改为最小化） */
  setHideBehavior(options: { intercept: boolean; action?: 'hide' | 'minimize' }): Promise<void>
  /** Handle a page beforeunload veto in every trusted desktop window. null restores Chromium's default veto. */
  setUnloadPrompt(options: { message: string; detail?: string; cancelLabel: string; confirmLabel: string } | null): Promise<void>
  /** reason 为 null = 现在退出不会丢东西 */
  preventQuit(options: QuitGuard | { reason: null }): Promise<void>
  openPrivacySettings(options: { pane: 'microphone' | 'screen' | 'systemAudio' | 'notifications' }): Promise<void>
  addListener(event: 'trayItem', callback: (event: { id: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'mainWindowWillHide', callback: (event: { reason: 'close' | 'minimize' }) => void): Promise<PluginListenerHandle>
  addListener(event: 'prepareQuit', callback: (event: Record<string, never>) => void): Promise<PluginListenerHandle>
}

// ─── InAppPurchase（只有 iOS，能力组 inAppPurchase）─────────────────────

export type InAppPurchaseErrorCode = 'IAP_BUSY' | 'IAP_INVALID_ARGUMENT' | 'IAP_PRODUCT_UNAVAILABLE' | 'IAP_UNAVAILABLE' | 'IAP_CANCELLED' | 'IAP_FAILED'
export type InAppPurchaseProductType = 'autoRenewable' | 'nonRenewable' | 'consumable' | 'nonConsumable' | 'unknown'
export interface InAppPurchaseTransaction {
  /** 十进制字符串 */
  transactionId: string
  originalTransactionId: string
  productId: string
  productType: InAppPurchaseProductType
  /** 小写 UUID */
  appAccountToken: string | null
  /** 'Production' | 'Sandbox' | 'Xcode' */
  environment: string
  /** 毫秒 */
  purchaseDate: number
  expirationDate: number | null
  revocationDate: number | null
  isUpgraded: boolean
  ownershipType: 'purchased' | 'familyShared'
  /** StoreKit 本机验签；服务端仍须向 Apple 复核 */
  verified: boolean
  jws: string
}
export interface InAppPurchaseProduct {
  id: string
  type: InAppPurchaseProductType
  displayName: string
  description: string
  displayPrice: string
  /** 十进制字符串 */
  price: string
  currency: string
  subscription: { periodUnit: 'day' | 'week' | 'month' | 'year' | 'unknown'; periodValue: number; groupId: string } | null
}
/** 原生不接后端：网页拿 transactionId / jws 交服务端发货，成功后 finish；没 finish 的交易下次 transactions() 还在 */
export interface InAppPurchasePlugin {
  getInfo(): Promise<{ bundleId: string; canMakePayments: boolean; storefront: string | null }>
  products(options: { productIds: string[] }): Promise<{ products: InAppPurchaseProduct[]; invalidProductIds: string[] }>
  /** appAccountToken 是 UUID */
  purchase(options: { productId: string; appAccountToken: string }): Promise<
    | { status: 'purchased'; transaction: InAppPurchaseTransaction }
    | { status: 'cancelled' }
    | { status: 'pending' }
  >
  /** 待发货 / 当前有效权益 */
  transactions(): Promise<{ unfinished: InAppPurchaseTransaction[]; current: InAppPurchaseTransaction[] }>
  /** 找不到返回 false */
  finish(options: { transactionId: string }): Promise<{ finished: boolean }>
  /** AppStore.sync()，会要求登录 Apple 账号 */
  restore(): Promise<void>
  manageSubscriptions(): Promise<void>
  /** 续订、家长批准、其他设备购买、退款；页面加监听前收到的会补发 */
  addListener(event: 'transactionUpdated', callback: (event: { transaction: InAppPurchaseTransaction }) => void): Promise<PluginListenerHandle>
}

// ─── BackgroundCall / BackgroundCamera / PencilDrawing ─────────────────────

export type BackgroundCallPermissionStatus = 'granted' | 'prompt' | 'denied' | 'unsupported'
export interface BackgroundCallPermission {
  status: BackgroundCallPermissionStatus
  denials: number
  platform: 'android' | 'ios'
  kind: 'overlay' | 'pip'
}
export type BackgroundCallLabelKey = 'card' | 'restore' | 'expand' | 'self' | 'micOn' | 'micOff' | 'tooFrequent' | 'switching'
export type BackgroundCallLabels = Partial<Record<BackgroundCallLabelKey, string>>
export interface BackgroundCallState {
  active: boolean
  micOn: boolean
  micEnabled: boolean
  /** The mic button's state-specific a11y label; labels.micOn/micOff are native fallback labels. */
  micLabel: string
  avatar: string | null
  avatarColor?: string
  name: string
  cameraId?: string | null
  /** Unknown label keys are ignored; missing keys use neutral English fallbacks. */
  labels?: BackgroundCallLabels
}
export interface BackgroundCallPlugin {
  permission(): Promise<BackgroundCallPermission>
  requestPermission(): Promise<BackgroundCallPermission>
  openSettings(): Promise<{ opened: boolean }>
  setState(options: { state: BackgroundCallState }): Promise<{ ready: boolean }>
  stop(): Promise<{ stopped: true }>
  addListener(event: 'action', callback: (event: { action: 'toggle-mic' | 'restore' }) => void): Promise<PluginListenerHandle>
  addListener(event: 'error', callback: (event: { message: string }) => void): Promise<PluginListenerHandle>
}
export interface BackgroundCameraDevice { id: string; name: string }
export interface BackgroundCameraPlugin {
  devices(): Promise<{ devices: BackgroundCameraDevice[] }>
  start(options: { request: { id: string; deviceId?: string | null } }): Promise<{ active: boolean }>
  stop(options: { id: string }): Promise<{ active: boolean }>
}
/** Page protocol marker; the native PencilDrawing template listens to its private WebKit handler. */
export interface PencilDrawingPlugin { readonly available?: boolean }

// ─── AppControl / FileExport（手机端核心）────────────────────────────

export interface AppLink {
  /** url：系统交给 App 的 scheme / 通用链接；wechat：微信带回的 extMsg / messageExt */
  kind: 'url' | 'wechat' | (string & {})
  value: string
}
export interface AppControlPlugin {
  getInfo(): Promise<AppInfo>
  /** 系统分享面板（iOS / Android） */
  shareText(options: { title?: string; text: string }): Promise<{ cancelled: boolean }>
  /** 在系统浏览器打开 http(s) URL；不会在外壳 WebView 内导航。 */
  openUrl(options: { url: string }): Promise<{ opened: boolean }>
  /** 只有 iOS：取走即清空，最多保留最近 8 条 */
  takePendingLinks?(): Promise<{ links: AppLink[] }>
  /** 只有 Android：PNG（base64）存进相册 */
  saveImage?(options: { data: string; filename?: string }): Promise<{ uri: string }>
  /** 只有 Android：PNG（base64）交给系统分享 */
  shareImage?(options: { data: string; filename?: string; title?: string }): Promise<{ cancelled: boolean }>
  /** 只有 Android */
  exitApp?(): Promise<void>
  /** 只有 iOS 会发（无数据）：队列有新内容，收到再调 takePendingLinks */
  addListener(event: 'appLinkPending', callback: () => void): Promise<PluginListenerHandle>
}

/** 只有 iOS：WKWebView 里 <a download> 不落盘，存到「文件」App。失败统一 FILE_EXPORT_FAILED */
export interface FileExportPlugin {
  /** 一次只有一个导出 */
  begin(options: { filename: string; size: number }): Promise<{ id: string }>
  /** data 为 base64，编码后每块 ≤ 256 KiB */
  append(options: { id: string; data: string }): Promise<void>
  /** 写满 size 后弹系统导出面板 */
  save(options: { id: string }): Promise<{ status: 'saved' | 'cancelled' }>
  /** 总要调；面板打开时拒绝 */
  discard(options: { id: string }): Promise<void>
}

// ─── WechatAuth / WechatShare（能力组 wechat，iOS / Android）─────────────

/** iOS 的拒绝码；Android 用 WECHAT_AUTH_TIMEOUT / WECHAT_AUTH_INTERRUPTED / WECHAT_SHARE_UNAVAILABLE / WECHAT_SHARE_INVALID_PARAMS 等 */
export type WechatErrorCode =
  | 'WECHAT_UNAVAILABLE' | 'WECHAT_NOT_INSTALLED' | 'WECHAT_BUSY' | 'WECHAT_INVALID_REQUEST'
  | 'WECHAT_AUTH_FAILED' | 'WECHAT_SHARE_FAILED' | 'WECHAT_TIMEOUT'
export type WechatMiniProgramVersion = 'release' | 'trial' | 'develop'
export interface WechatMiniProgramTarget {
  /** 小程序原始 ID（gh_…） */
  userName: string
  path: string
  version: WechatMiniProgramVersion
}
export interface WechatAuthPlugin {
  /** SDK 注册成功且装了微信 */
  isAvailable(): Promise<{ available: boolean }>
  /** snsapi_userinfo，每次都要用户在微信里确认；用户取消回 { cancelled: true } */
  authorize(): Promise<{ code: string; cancelled?: undefined } | { cancelled: true; code?: undefined }>
}
export interface WechatSharePlugin {
  isAvailable(): Promise<{ available: boolean }>
  /** 只表示微信界面已拉起（微信不回传可信的分享结果）。iOS 的 title 可省（用 App 名），Android 必填 */
  shareMiniProgram(options: WechatMiniProgramTarget & { webpageUrl: string; title: string; description?: string }): Promise<{ status: 'opened' }>
  /** 只有 iOS */
  openMiniProgram?(options: WechatMiniProgramTarget): Promise<{ launched: true }>
}

export interface StatusBarThemePlugin {
  setTheme(options: { color: string; darkIcons: boolean }): Promise<void>
  setScrim(options: { visible: boolean; color?: string; darkIcons?: boolean }): Promise<void>
}

// ─── 汇总 ──────────────────────────────────────────────────────

/** 插件按壳与能力组出现；这里没声明的插件（NativeRecorder、ScreenCapture、WebBundleUpdater、Push…）为 unknown */
export interface AppShellPlugins {
  App?: AppPlugin
  Permissions?: PermissionsPlugin
  RecordingLocalFile?: RecordingLocalFilePlugin
  SystemAudio?: SystemAudioPlugin
  BackgroundUpload?: BackgroundUploadPlugin
  Windows?: WindowsPlugin
  SystemShell?: SystemShellPlugin
  Workspace?: WorkspacePlugin
  TextExtract?: TextExtractPlugin
  InAppPurchase?: InAppPurchasePlugin
  BackgroundCall?: BackgroundCallPlugin
  BackgroundCamera?: BackgroundCameraPlugin
  PencilDrawing?: PencilDrawingPlugin
  StatusBarTheme?: StatusBarThemePlugin
  AppControl?: AppControlPlugin
  FileExport?: FileExportPlugin
  WechatAuth?: WechatAuthPlugin
  WechatShare?: WechatSharePlugin
  [name: string]: unknown
}

/** 桌面壳预加载挂的 window.appshell */
export interface DesktopAppShell {
  platform: 'desktop'
  /** 'main' 或辅助窗口的 id */
  windowId: string
  /** process.platform：darwin / win32 / linux */
  os: string
  /** 解析不出时为 null */
  info: DesktopShellInfo | null
  plugins: AppShellPlugins
}

// ─── 通用能力组 v1（共享契约）────────────────────────────────────
// 同名同语义；某平台没实现就不注册插件，xxxAvailable() 同步返回 false，方法抛「<Plugin> 不可用：当前壳没有启用 <capability> 能力」。
// 所有方法返回 Promise；失败 reject 的错误对象带 code：INVALID_ARGUMENT / UNSUPPORTED / PERMISSION_DENIED / CANCELLED / FAILED / LOCKED_OUT。
// 事件订阅（onXxx）返回 handle；插件不存在时返回一个空的 handle（remove 不做事）。

export type NativePluginErrorCode =
  | 'INVALID_ARGUMENT' | 'UNSUPPORTED' | 'PERMISSION_DENIED' | 'CANCELLED' | 'FAILED' | 'LOCKED_OUT'

// Clipboard

export interface ClipboardImage { data: string | null; mime: string | null }
export function clipboardAvailable(): boolean
export function writeClipboardText(text: string): Promise<{ ok: true }>
/** 没有内容时 text 为 ''。 */
export function readClipboardText(): Promise<{ text: string }>
/** data 为 base64；mime 缺省 image/png。 */
export function writeClipboardImage(options: { data: string; mime?: string }): Promise<{ ok: true }>
export function readClipboardImage(): Promise<ClipboardImage>

// LocalNotifications

export type LocalNotificationPermissionStatus = 'granted' | 'denied' | 'prompt' | 'unsupported'
export interface LocalNotification {
  id: string
  title: string
  body: string
  /** epoch ms */
  at: number
  data?: Record<string, unknown>
}
export interface LocalNotificationEvent { id: string; data?: Record<string, unknown> }
export function localNotificationsAvailable(): boolean
export function requestLocalNotificationPermission(): Promise<{ status: LocalNotificationPermissionStatus }>
/** id 1-128 字符 [A-Za-z0-9._-]；at 必须晚于当前时间；最多 64 条。 */
export function scheduleLocalNotification(options: {
  id: string
  title: string
  body: string
  /** epoch ms，必须晚于当前时间 */
  at: number
  data?: Record<string, unknown>
}): Promise<{ id: string }>
export function cancelLocalNotification(id: string): Promise<{ ok: true }>
export function cancelAllLocalNotifications(): Promise<{ ok: true }>
export function listLocalNotifications(): Promise<{ notifications: LocalNotification[] }>
/** 用户点通知时触发。 */
export function onLocalNotification(callback: (event: LocalNotificationEvent) => void): Promise<PluginListenerHandle>

// SecureStorage

export function secureStorageAvailable(): boolean
export function secureStorageGet(key: string): Promise<{ value: string | null }>
export function secureStorageSet(key: string, value: string): Promise<{ ok: true }>
export function secureStorageRemove(key: string): Promise<{ ok: true }>
export function secureStorageClear(): Promise<{ ok: true }>

// Network

export type NetworkType = 'wifi' | 'cellular' | 'ethernet' | 'none' | 'unknown'
export interface NetworkStatus { connected: boolean; type: NetworkType; metered: boolean }
export function networkAvailable(): boolean
export function networkStatus(): Promise<NetworkStatus>
export function onNetworkChange(callback: (status: NetworkStatus) => void): Promise<PluginListenerHandle>

// BarcodeScanner（仅 Android / iOS）

export interface BarcodeResult { text: string; format: string }
export function barcodeScannerAvailable(): boolean
/** 用户取消时 reject CANCELLED。 */
export function scanBarcode(options?: { torch?: boolean }): Promise<BarcodeResult>

// Biometrics

export type BiometricKind = 'face' | 'fingerprint' | 'iris' | 'none'
export function biometricsAvailable(): boolean
/** 取消 reject CANCELLED；多次失败 / 锁定 reject LOCKED_OUT。 */
export function authenticateBiometric(options: {
  reason: string
  title?: string
  subtitle?: string
  cancelLabel?: string
}): Promise<{ success: true }>

// AudioPlayer

export type AudioPlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'
export interface AudioStatus {
  state: AudioPlayerState
  positionMs: number
  durationMs: number
  error?: string
}
export function audioPlayerAvailable(): boolean
/** url 只接受 https://；同一时刻最多 4 个实例。 */
export function loadAudio(options: {
  url: string
  headers?: Record<string, string>
  autoplay?: boolean
  loop?: boolean
}): Promise<{ id: string }>
export function playAudio(id: string): Promise<{ ok: true }>
export function pauseAudio(id: string): Promise<{ ok: true }>
export function seekAudio(id: string, positionMs: number): Promise<{ ok: true }>
export function stopAudio(id: string): Promise<{ ok: true }>
/** volume 0..1 */
export function setAudioVolume(id: string, volume: number): Promise<{ ok: true }>
export function audioStatus(id: string): Promise<AudioStatus>
export function onAudioStatus(callback: (status: AudioStatus) => void): Promise<PluginListenerHandle>

// ImagePicker

export interface PickedImageFile {
  name: string
  mime: string
  size: number
  /** base64 */
  data: string
}
/** 用户取消返回 { files: [] }；source: 'camera' 时 limit 必须为 1。 */
export function imagePickerAvailable(): boolean
export function pickImages(options?: {
  source?: 'library' | 'camera'
  /** 1..9，默认 1 */
  limit?: number
  /** 默认 image */
  mediaType?: 'image' | 'video' | 'any'
}): Promise<{ files: PickedImageFile[] }>

// Geolocation

export interface GeoPosition {
  latitude: number
  longitude: number
  accuracy: number
  altitude: number | null
  /** epoch ms */
  timestamp: number
}
export interface GeoWatchEvent extends GeoPosition { id: string }
/** timeoutMs 1000..60000（默认 10000）；超时 reject FAILED，未授权 reject PERMISSION_DENIED。 */
export function geolocationAvailable(): boolean
export function getCurrentPosition(options?: { timeoutMs?: number; highAccuracy?: boolean }): Promise<GeoPosition>
export function watchPosition(): Promise<{ id: string }>
export function clearWatchPosition(id: string): Promise<{ ok: true }>
export function onPosition(callback: (position: GeoWatchEvent) => void): Promise<PluginListenerHandle>

// Screen

export type ScreenOrientation = 'portrait' | 'landscape' | 'auto'
export function screenAvailable(): boolean
export function setKeepAwake(enabled: boolean): Promise<{ ok: true }>
export function setScreenOrientation(orientation: ScreenOrientation): Promise<{ ok: true }>
/** iOS 没有全屏概念，reject UNSUPPORTED。 */
export function setFullScreen(enabled: boolean): Promise<{ ok: true }>

// Haptics（仅 Android / iOS）

export type HapticImpactStyle = 'light' | 'medium' | 'heavy'
export type HapticNotificationType = 'success' | 'warning' | 'error'
export function hapticsAvailable(): boolean
export function hapticImpact(style: HapticImpactStyle): Promise<{ ok: true }>
export function hapticNotification(type: HapticNotificationType): Promise<{ ok: true }>
/** durationMs 1..2000 */
export function vibrateDevice(durationMs: number): Promise<{ ok: true }>

// PrivacyScreen

export function privacyScreenAvailable(): boolean
export function setPrivacyScreenEnabled(enabled: boolean): Promise<{ ok: true }>
export function onCaptureChanged(callback: (event: { captured: boolean }) => void): Promise<PluginListenerHandle>

// FileSaver

/** iOS 走系统分享面板回 { shared: true }，其它平台回保存路径；用户取消 reject CANCELLED。 */
export function fileSaverAvailable(): boolean
export function saveFile(options: { name: string; mime: string; data: string }): Promise<{ path: string } | { shared: true }>

// AppControl 核心扩展

export interface AppInfo {
  appVersion: string
  build: number
  platform: 'android' | 'ios' | 'desktop' | 'harmony'
  osVersion: string
  arch: string
  deviceModel: string | null
}
/** 优先 AppControl.getInfo；否则回退 window.appshell.info（桌面 / 鸿蒙）；都没有返回 null。 */
export function appInfo(): Promise<AppInfo | DesktopShellInfo | null>
/** 只允许 https / http / tel / mailto；其它协议 reject INVALID_ARGUMENT。 */
export function openExternalUrl(url: string): Promise<{ opened: boolean }>
/** 至少要有 text、url 或非空 files；files 最多 10 个；桌面端 reject UNSUPPORTED。 */
export function shareContent(options: {
  text?: string
  url?: string
  files?: { name: string; mime: string; data: string }[]
}): Promise<{ shared: boolean }>
export function takePendingLinks(): Promise<{ urls: string[] }>
