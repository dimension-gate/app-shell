<div align="center">

# 维度之门 · Dimension Gate

**一份 Web 代码，长出七端原生外壳。**

把同一套前端构建成 Android · iOS · HarmonyOS · macOS · Windows · Linux 与微信小程序：
原生能力按需编入，原生工程每次重新生成，网页热更新本地打包。

[![CI](https://github.com/dimension-gate/app-shell/actions/workflows/ci.yml/badge.svg)](https://github.com/dimension-gate/app-shell/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white)](#快速开始)
[![License](https://img.shields.io/badge/license-MIT-65ebd5)](LICENSE)
[![Targets](https://img.shields.io/badge/targets-Android%20%C2%B7%20iOS%20%C2%B7%20HarmonyOS%20%C2%B7%20Desktop%20%C2%B7%20Mini%20Program-4c6ef5)](#能力矩阵)

[快速开始](#快速开始) · [本地 Demo](#本地-demo) · [能力矩阵](#能力矩阵) · [热更新](#热更新) · [发布与签名](#发布与签名) · [文档](#文档) · [English](#english)

</div>

---

> 应用仓库里只有 Web 代码和一份 `appshell.config.json`。
> Gradle / Xcode / Hvigor / Electron 工程不进版本库，每次构建重新生成；原生插件集中维护，所有应用共用同一份修复。
>
> 这里只做实打实的本地构建：生成工程、出安装包、打热更新包。托管制品服务、封闭发布平台和构建计划不在这个开源版本里。

## 为什么

- **一套 Web，多端原生。** 同一份 `dist` 同时喂给 WKWebView、Android WebView、ArkWeb 和 Electron；平台差异收敛在 `dimension-gate/web` 的 `shellPlatform()` 后面。
- **原生能力是开关，不是复制粘贴。** 录音、热更新、推送、微信、内购、后台上传、屏幕共享、本地工作区……每个能力组只在启用的平台上编入对应原生代码；没启用的平台连插件类都不存在，页面按「插件是否存在」降级。
- **原生工程是一次性产物。** 平台升级、iOS 新 SDK、Gradle 变更只改外壳；应用仓库下一次构建自动拿到。
- **热更新有契约。** 包内清单记录 appId、环境、Web 版本、源码提交与是否 dirty；原生侧只接受同 appId、同环境、干净源码的包，两阶段确认，坏包自动回退。
- **不上传也能用。** Android APK、桌面安装包、HarmonyOS HAP 和热更新包都在本机产出，`.appshell/out/` 里的文件加上 SHA-256 就能自行分发。
- **官方上传是可选动作。** 只有 iOS TestFlight 与微信小程序开发版走官方上传，使用你自己的账号和密钥。微信 `--dry-run` 不读私钥、不连接微信；iOS `--dry-run` 只跳过 TestFlight 上传，IPA 构建与 Xcode 自动签名仍可能访问 Apple。

## 它做了什么

```
 你的仓库                                    dimension-gate
┌────────────────┐                     ┌─────────────────────────────────────┐
│ src/           │                     │  doctor   检查 JDK 21 / SDK / Xcode  │
│ package.json   │   appshell.config   │     │                               │
│ appshell.      │ ──────────────────▶ │     ▼                               │
│ config.json    │                     │  prebuild  .appshell/<平台> 生成工程  │
└────────────────┘                     │     │                               │
                                       │     ▼                               │
┌────────────────┐                     │  build     APK · IPA · HAP ·        │
│ icons / res    │ ──────────────────▶ │            dmg · exe · AppImage ·   │
└────────────────┘                     │            小程序工程 zip            │
                                       │     │                               │
                                       │     ▼                               │
                                       │  webbundle Android zip / 桌面 tar.gz│
                                       │  publish   TestFlight / 微信（可选） │
                                       └─────────────────────────────────────┘
```

生成物在 `.appshell/` 下，默认不进版本库（`.gitignore` 加一行 `/.appshell/` 即可）：

```
.appshell/
├── android/  ios/  desktop/  harmony/  miniprogram/   # 本次生成的原生工程
└── out/                                              # 安装包、热更新包与 SHA-256
```

## 快速开始

**环境**：Node.js ≥ 22.18。按目标安装 JDK 21 + Android SDK 36 / Xcode + CocoaPods / DevEco Studio。
`doctor` 会按平台列出实际检查过的位置和安装方法。

安装 CLI（源码方式；npm 包发布另行确认）：

```sh
git clone https://github.com/dimension-gate/app-shell && cd app-shell
npm ci
npm link                                   # 之后可直接用 appshell / dg
# 或者不 link：node /path/to/gate/bin/appshell.mjs ...
```

```sh
appshell doctor                # 所有平台
appshell doctor android        # 只查一个平台
```

应用仓库根目录放一份 `appshell.config.json`（字段全部必填、没有默认值；完整示例见
[`examples/demo/appshell.config.json`](examples/demo/appshell.config.json)）：

```jsonc
{
  "schemaVersion": 1,
  "engine": "webview",
  "app": { "name": "Demo", "version": "1.0.0" },
  "web": { "command": ["npm", "run", "build"], "outDir": "dist", "version": { "packageJson": "package.json" } },
  "android": { "applicationId": "com.example.demo", "versionCode": 1, "...": "..." },
  "ios":     { "bundleId": "com.example.demo", "buildNumber": 1, "...": "..." },
  "environments": { "test": { "...": "..." }, "prod": { "...": "..." } }
}
```

```sh
appshell build android --env test --type debug      # → .appshell/out/Demo-android-1.0.0-test-debug.apk
appshell build ios     --env test --type debug --simulator
appshell prebuild ios  --env test                   # 只生成工程，用 Xcode 打开 .appshell/ios/.../App.xcworkspace
appshell build desktop --env test --type debug      # 当前系统、当前架构的免安装目录
appshell build desktop --env test --type release --os linux   # Linux x64 AppImage（可在 macOS 上交叉打）
appshell build harmony --env test --type debug      # 未签名 HAP，用于检查构建结果
appshell build miniprogram --env test               # 小程序工程 zip + SHA-256，不是 wxapkg
```

构建时注入 `APPSHELL_PLATFORM`、`APPSHELL_ENV`、`APPSHELL_APP_ID`，再加上配置里该环境的 `buildEnv`。

> **干净源码是硬要求。** Web 工作区必须是干净的提交；`--allow-dirty` 只给调试包用，
> 清单会记为 dirty，热更新契约会拒收。

## 本地 Demo

[`examples/demo`](examples/demo) 是一个不依赖任何前端库、也不需要后端的完整示例：一个静态 HTML、一个只做文件复制的小型 Node 构建脚本，加上本地 `package.json` 版本号。`webview` 与桌面构建各跑自己的输出目录。

Demo 自身没有 npm 依赖：不需要为它执行 `npm ci` 或 `npm link`，只需要 Node 和本仓库的 CLI 源码（下面的 `GATE` 路径）。上面的源码安装步骤是给应用仓库使用 `appshell` / `dg` 命令的，与 Demo 构建是两件事。

```sh
cd examples/demo
npm run build            # → dist/index.html（桌面网页版）
npm run build:shell      # → dist-shell/index.html（WebView 外壳）

GATE=/path/to/gate
node "$GATE/bin/appshell.mjs" config   --env test
node "$GATE/bin/appshell.mjs" prebuild miniprogram --env test
node "$GATE/bin/appshell.mjs" build    miniprogram --env test
node "$GATE/bin/appshell.mjs" build    android     --env test --type debug   # 需要 JDK 21 + Android SDK
node "$GATE/bin/appshell.mjs" build    desktop     --env test --type debug   # 需要 Electron 运行时
```

产物在 `examples/demo/.appshell/out/` 与 `.appshell/<平台>/`，已加入该示例的 `.gitignore`。
示例的域名、AppID、团队标识都是 `example.com` / `com.example.*` / `wx0000000000000000` 这类明显占位符；签名材料全部留空，不会替你签名或上传。

## 能力矩阵

`✓` 该端原生实现；`◐` 部分能力或降级实现；`—` 该端不提供，插件不会出现。

| 能力组 | 插件 | Android | iOS | 桌面 | Harmony | 小程序 |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| core（总是启用） | `StatusBarTheme` `AppControl` `FileExport` `App` | ✓ | ✓ | ✓ | ✓ | — |
| `permissions` | `Permissions` | ✓ | ✓ | ✓ | ✓ | — |
| `recording` | `NativeRecorder` `RecordingKeepAlive` `RecordingLocalFile` `SystemAudio` | ✓ 前台服务，锁屏/后台不断 | ✓ AVAudioEngine，后台/锁屏不断 | ✓ 页面采集 + 主进程落盘 | ◐ Web 采集 + 长时任务，无 NativeRecorder | — |
| `hotUpdate` | `WebBundleUpdater` | ✓ 两阶段确认、坏包回退 | ✓ 可与 Android 共用热更包 | ✓ 主进程下载，本地端点 | — | — |
| `wechat` | `WechatAuth` `WechatPay` `WechatShare` | ✓ | ✓（无支付） | — | — | — |
| `inAppPurchase` | `InAppPurchase` | — | ✓ StoreKit 2 原语 | — | — | — |
| `backgroundUpload` | `BackgroundUpload` | ✓ WorkManager，进程被杀后重排 | ✓ 后台 URLSession，App 被杀仍继续 | ✓ 主进程队列，重启续传 | — | — |
| `push` | `Push` | ✓ JPush（厂商通道）/ Getui | ✓ 直连 APNs | —（用网页 Notification） | — | — |
| `systemAudio` | `SystemAudio` | ◐ 随 `recording` | — | ✓ macOS 14.2+ / Windows loopback | — | — |
| `screenCapture` | `ScreenCapture` | ✓ RTMPS 推流 + 原生续租 + 回放补传 | ✓ 广播上传扩展 | ✓ 列来源 / 快照 / getDisplayMedia | — | — |
| `workspace` | `Workspace` | — | — | ✓ 用户选定目录的列出/搜索/读写/同步/直传/脚本 | — | — |
| `textExtract` | `TextExtract` | — | — | ✓ 纯文本 / docx / pptx 分页正文 | — | — |
| `windows` | `Windows` | — | — | ✓ 多窗口、锚点、自绘窗口 | — | — |
| `system` | `SystemShell` | ✓ 系统栏 | ✓ 系统栏 | ✓ 托盘 / 菜单 / 主窗控制 | — | — |
| `backgroundCall` | `BackgroundCall` | ✓ 悬浮窗 + 前台服务并保活 WebView | ✓ 视频通话画中画 | — | — | — |
| `backgroundCamera` | `BackgroundCamera` | — | ✓ 多任务摄像头 | — | — | — |
| `pencilDrawing` | `PencilDrawing` | — | ✓ iPad Scribble 协作 | — | — | — |

小程序是 `webview` 引擎的一个**目标**，不是第三种引擎：它用 `<web-view>` 加载已经部署的 HTTPS 站点，
不内置 Web `dist`，也不走客户端热更新通道。详见 [docs/miniprogram.md](docs/miniprogram.md)。

Web 侧统一入口：

```ts
import { shellPlatform, nativeRecorderAvailable, startNativeRecording } from 'dimension-gate/web'

shellPlatform()   // 'ios' | 'android' | 'desktop' | 'harmony' | 'miniprogram' | 'web'
```

## 热更新

热更新包是同一份 Web 产物的压缩包，带一份 `appshell-build.json` 清单：

```jsonc
{
  "schemaVersion": 1,
  "appId": "com.example.demo",
  "platform": "android-webbundle",
  "environment": "test",
  "webVersion": "1.2.3",
  "sourceCommit": "0123456789abcdef0123456789abcdef01234567",
  "sourceDirty": false
}
```

原生侧只接受 **同 appId、同环境、干净源码** 的包。Android / iOS 两阶段确认：启用后连续两次冷启动没确认就回退内置产物；
解压有大小 / 条目数 / zip-slip 限制，坏包直接丢弃。桌面由主进程下载、校验 `.sha256`、解压，页面通过插件或
`<endpointPrefix>/web-bundle-{status,apply,ready}` 本地端点确认。

```sh
appshell webbundle android --env test        # → .appshell/out/...-android-webbundle-...zip + .sha256
appshell webbundle desktop --env test        # → ustar tar.gz + .sha256
```

最新版本接口返回 `{ "version": "1.2.3", "url": "https://…" }`，同地址追加 `.sha256` 提供校验值；下载与查询只接受 HTTPS。
完整的包格式、响应格式、确认流程与限制见 [docs/hot-update.md](docs/hot-update.md)。本仓库不托管 OTA 服务，示例不会访问真实网络。

## 发布与签名

开源版本只保留两条官方上传路径，其他平台在本机出包：

| 平台 | 产物 | 官方上传 |
| --- | --- | --- |
| Android | `.apk` + 热更新 `.zip` | 自行分发 |
| 桌面 | dmg / exe / AppImage / 免安装目录 + `.tar.gz` 热更新包 | 自行分发 |
| HarmonyOS | `.hap`（debug 未签名；release 需签名） | 自行分发 |
| iOS | simulator `.app.zip` / `.ipa` | `publish ios --kind app` → TestFlight |
| 微信小程序 | 工程 `.zip` + `.sha256` | `publish miniprogram --kind app` → 开发版 |

```sh
appshell publish ios --env prod --kind app                 # 构建 release IPA 并上传 TestFlight
appshell publish ios --env prod --kind app --dry-run       # 构建 IPA、校验 ASC 参数，不上传
appshell publish miniprogram --env test --kind app --robot 1 --notes '首版' --dry-run
```

- **iOS**：TestFlight 上传需要 `APPSHELL_ASC_KEY_PATH` / `APPSHELL_ASC_KEY_ID` / `APPSHELL_ASC_ISSUER_ID`；真机签名可用 `ios.teamId` + 本机 Xcode 账号。`--dry-run` 会完成 IPA 构建与 App Store Connect 参数检查，但**不上传 TestFlight**；Xcode 自动签名 / 描述文件更新仍可能访问 Apple。
- **微信小程序**：真实上传需要 `APPSHELL_WX_MP_KEY_PATH` 指向微信后台下载的代码上传私钥，并配置上传出口 IP 白名单。`--dry-run` 生成工程 / 归档，**不读取私钥、不连接微信、不使用任何密钥**。`--robot` 为 1–30，`--notes` 必填且不超过 1024 UTF-8 字节。
- 上传不等于审核或发布：TestFlight 之后仍需在 App Store Connect 提交审核；微信上传之后仍需在后台管理体验版、提审与发布。
- 签名材料与上传凭据都不进仓库。配置里没有发布服务或发行环境字段，本版本也不依赖任何托管制品服务。

### 签名与 SDK 前提

- **Android**：release APK 需要 `android.signing.propertiesFile` 指向 keystore 配置（storeFile/storePassword/keyAlias/keyPassword）；debug 不需要。示例将此字段留 `null`；需要 release 包时把它指向本机的 keystore 配置。
- **iOS**：真机需要 Apple 开发者团队与有效证书 / 描述文件；`ios.teamId` 为 `null` 时只能出模拟器包。TestFlight 需要 App Store Connect API Key。
- **HarmonyOS**：release HAP 需要华为 AGC 的 `.p12`、`.cer`、`.p7b` 与本机签名 JSON（`harmony.signing.configEnv`）；debug 恒为未签名包。
- **桌面**：默认不签名（macOS 补 ad-hoc 签名）。设置 `APPSHELL_MAC_IDENTITY` / `APPSHELL_WIN_CERT_SHA1` 才进行 Developer ID / Windows 代码签名；公证凭据按 electron-builder 约定通过环境变量提供。
- **小程序**：需要微信主体资质、`web-view` 业务域名和代码上传私钥；Dimension Gate 不会自动开通域名或上传权限。

> **验证边界**：本仓库的测试覆盖生成器、配置、包清单与 CLI 分支，不代表任何真机行为已经验收。录音、推送、微信、屏幕共享、签名、TestFlight、微信上传和 HarmonyOS 设备安装都需要对应的账号、工具链与设备，本开源快照没有在这些真机上实际跑过。iOS 模拟器验证不能当作真机验证。

## 两种引擎

| | `webview` | `nsh` |
| --- | --- | --- |
| 界面 | 你的 Web 页面 | TSX → 原生控件（Rust 渲染） |
| 目标 | Android / iOS / HarmonyOS / 桌面 / 小程序 | Android / iOS / 桌面 / Web |
| 适合 | 已有 Web 产品要上架、要原生能力 | 只想用 TSX 写原生界面 |

NSH 的本地构建示例见 [`examples/nsh-hello`](examples/nsh-hello)：`nsh` 版本锁定、环境值、目标平台配置都在一个文件里，OTA 与签名材料留空。

## 仓库结构

```
src/             CLI 与各平台生成器（Node，无构建步骤）
templates/       原生工程模板与插件源码（Android / iOS / HarmonyOS / 桌面 / 小程序）
web/             Web SDK（index.js / index.d.ts，无依赖）
docs/            配置、能力、平台细节与热更新契约
examples/        demo（可本地构建）、nsh-hello
test/            node --test，生成物与运行时行为
.github/         GitHub Actions（仅测试）
```

## 开发

```sh
npm ci
npm test          # node --test
npm run check     # 语法检查 + 全量测试
```

模板改动后，用示例或自己的应用跑 `build android` / `build ios --simulator` 验证；Android 生成工程里的
`./gradlew testDebugUnitTest` 会跑全部插件单测（随能力组一起带入）。原生工具链是否可用以 `doctor` 和各平台构建结果为准。

## 当前边界

- 配置只支持 `schemaVersion: 1`；未知字段（包括旧的发布字段）直接报错，不做静默忽略或自动迁移。
- 没有托管制品服务、构建计划或平台下发配置；只支持 `schemaVersion: 1` 的应用内配置文件。
- iOS 原生录音、锁屏、来电、蓝牙与长录音仍需真机验收；本仓库的验证只覆盖纯逻辑与生成物。
- Harmony 暂不提供 `hotUpdate` / `wechat` / `push` / `screenCapture` / `NativeRecorder`。
- iOS 无 `WechatPay`；桌面无 `push` / `wechat`。
- 小程序只做远程网页容器，能力受微信 `web-view` 限制。
- 一般规则：原生层的行为以生成的工程和真机为准，JS 单测覆盖的是生成器与契约，不是平台运行时。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/config.md](docs/config.md) | `appshell.config.json` 全部字段与校验规则 |
| [docs/design.md](docs/design.md) | 设计取舍与生成流程 |
| [docs/capabilities-v2.md](docs/capabilities-v2.md) | 各能力组的接口与配置 |
| [docs/ios-capabilities.md](docs/ios-capabilities.md) | iOS 插件、扩展与签名 |
| [docs/desktop-extension.md](docs/desktop-extension.md) | 桌面 / iOS / Android 业务扩展 |
| [docs/screen-capture.md](docs/screen-capture.md) | 屏幕采集 / 共享 / 回放协议 |
| [docs/hot-update.md](docs/hot-update.md) | 热更新包、最新版本接口与两阶段确认 |
| [docs/miniprogram.md](docs/miniprogram.md) | 微信小程序目标 |
| [docs/harmony.md](docs/harmony.md) | HarmonyOS ArkWeb 目标 |
| [CHANGELOG.md](CHANGELOG.md) | 公开版本的变更记录 |

## English

**Dimension Gate** builds Android, iOS, HarmonyOS, macOS, Windows, Linux and WeChat mini-program packages from a single web codebase.

One `appshell.config.json` in your web repo, no native project checked in: every build regenerates Gradle / Xcode / Hvigor / Electron projects, pulls in only the native capability groups you enabled, and shares the same native fixes across all apps.

```sh
npm ci && npm link
appshell doctor
appshell build android --env test --type debug
appshell build ios     --env test --type debug --simulator
appshell build desktop --env test --type debug
```

- **Local first**: installers, HAPs, mini-program project zips and web-update bundles are produced on your machine under `.appshell/out/`, with SHA-256 sidecars.
- **Capabilities as switches**: recording, hot update, push, WeChat, IAP, background upload, screen capture, local workspace, background call/camera, Pencil — compiled per platform.
- **Hot updates with a contract**: bundles carry appId, environment, web version and commit; dirty or cross-environment bundles are rejected; two-phase confirm with rollback.
- **Two optional uploads only**: iOS to TestFlight and WeChat mini-program development versions, both with your own credentials. WeChat `--dry-run` never reads the key or contacts WeChat; iOS `--dry-run` skips the TestFlight upload, but Xcode automatic signing may still contact Apple.
- **Node ≥ 22.18.** MIT licensed. Docs are currently in Chinese; this English section is the short entry point.
- **Honest scope**: generator and contract tests run here; no physical-device, signing, TestFlight or WeChat upload validation is claimed by this snapshot.

## License

[MIT](LICENSE) © Dimension Gate contributors. Third-party SDKs and assets keep their own licenses; this repository does not claim them as its own.
