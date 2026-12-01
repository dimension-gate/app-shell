<div align="center">

# Dimension Gate (维度之门)

将 Web 前端打包为 Android、iOS、HarmonyOS、macOS 和 Windows、Linux 桌面应用，也能生成微信小程序工程。

[![CI](https://github.com/dimension-gate/app-shell/actions/workflows/ci.yml/badge.svg)](https://github.com/dimension-gate/app-shell/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white)](#快速开始)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[快速开始](#快速开始) · [工作原理](#工作原理) · [平台能力](#平台能力) · [热更新与发布](#热更新与发布) · [文档](#文档) · [English](#english)

</div>

## 简介

Dimension Gate 是一个多端应用构建工具。业务仓库维护 Web 代码和一份 `appshell.config.json`，不必提交 Gradle、Xcode 或 Electron 工程。CLI 根据配置生成各端工程，只编入启用的原生插件。

已有 Web 应用使用 `webview` 引擎。项目也支持 `nsh` 引擎，用 TSX 描述界面、由 Rust 渲染原生控件，见 [`examples/nsh-hello`](examples/nsh-hello)。

## 工作原理

```text
Web 源码 + appshell.config.json + 图标资源
  doctor     检查本机 JDK / SDK / Xcode
  prebuild   生成原生工程 → .appshell/<平台>/
  build      构建安装包或小程序工程压缩包 → .appshell/out/
  webbundle  生成 Android 或桌面热更新包 → .appshell/out/
  publish    上传 TestFlight 或微信开发版（可选）
```

把 `/.appshell/` 加入应用仓库的 `.gitignore`，避免提交生成物。

## 快速开始

### 环境依赖

- 通用：Node.js ≥ 22.18、Git 和 `zip`
- Android：JDK 21、Android SDK 36（含 `platform-tools` 和 `build-tools 36.0.0`）
- iOS：macOS、Xcode 和 CocoaPods

### 构建示例项目

从源码跑[示例](examples/demo)。生成小程序工程不用安装原生 SDK，也不用微信账号。

```sh
git clone https://github.com/dimension-gate/app-shell.git
cd app-shell
npm ci
cd examples/demo
node ../../bin/appshell.mjs build miniprogram
```

工程在 `.appshell/miniprogram/`，ZIP 和校验文件在 `.appshell/out/`。要用微信开发者工具预览，先换成自己的 AppID 和已配置的站点域名。小程序用 `<web-view>` 加载已部署的 HTTPS 页面，不打包本地 `dist`，也不走客户端热更新。

示例只有一套 `environments`，所以命令不用传 `--env`。如果自己的配置声明了多套环境，再用 `--env <名称>` 选择其中之一。

在同一个目录下，有对应工具链就可以继续构建 Android 调试包或 iOS 模拟器包：

```sh
# Android：JDK 21 和 Android SDK 36
node ../../bin/appshell.mjs doctor android
node ../../bin/appshell.mjs build android --type debug

# iOS 模拟器：macOS、Xcode 和 CocoaPods
node ../../bin/appshell.mjs doctor ios
node ../../bin/appshell.mjs build ios --type debug --simulator
```

用在自己的项目里时，从[示例配置](examples/demo/appshell.config.json)开始，替换 Web 构建命令、输出目录、App ID 和图标。想直接使用 `appshell` 或 `dg`，在 App Shell 仓库根目录运行 `npm link`，再回到应用目录执行命令。[配置文档](docs/config.md)列出了完整字段。

提交应用源码后再构建。构建变量和 `--allow-dirty` 的用法见[配置文档](docs/config.md)。

### 前端调用

移动端插件通过 `Capacitor.Plugins.*` 暴露，桌面和 HarmonyOS 通过 `appshell.plugins.*` 暴露。可以从 `dimension-gate/web` 导入 SDK，先检查当前平台是否提供对应能力：

```ts
import { shellPlatform, nativeRecorderAvailable } from 'dimension-gate/web'

const platform = shellPlatform()
const canRecordNatively = nativeRecorderAvailable()
```

## 平台能力

`✓` 表示该平台有对应实现，`◐` 表示只支持部分能力。具体配置和接口见[能力文档](docs/capabilities-v2.md)。

| 能力 | Android | iOS | 桌面 | HarmonyOS | 小程序 |
| --- | --- | --- | --- | --- | --- |
| 系统权限 | ✓ | ✓ | ✓ | ◐ 已声明权限 | — |
| 录音 | ✓ 前台服务 | ✓ AVAudioEngine，后台采集需配置 | ✓ 网页采集、主进程落盘 | ◐ Web 采集与长时任务辅助 | — |
| 热更新 | ✓ 下次启动生效 | ✓ 下次启动生效，可复用兼容的 Android 包 | ✓ 主进程下载，支持 `prompt` | — | — |
| 微信登录、支付、分享 | ✓ | ◐ 登录、分享 | — | — | — |
| 内购 | — | ✓ StoreKit 2 | — | — | — |
| 后台上传 | ✓ WorkManager | ✓ 后台 URLSession | ✓ 持久队列 | — | — |
| 推送 | ✓ 极光 / 个推 | ✓ APNs | — | — | — |
| 系统声音 | ◐ 随录音能力提供 | — | ✓ macOS 14.2+ / Windows | — | — |
| 屏幕采集 | ✓ | ✓ 广播扩展 | ✓ 来源选择、快照与 `getDisplayMedia` | — | — |
| 本地工作区、文本提取 | — | — | ✓ | — | — |
| 多窗口、托盘、菜单 | — | — | ✓ | — | — |
| 后台通话 | ✓ 悬浮窗与前台服务 | ✓ 画中画 | — | — | — |
| 后台摄像头、Pencil | — | ✓ | — | — | — |

通用能力组（`clipboard` 等 13 个）只提供平台原语，插件名、方法与参数在支持的平台上一致，接口见[通用能力组文档](docs/capabilities-v3.md)：

| 能力组 | Android | iOS | 桌面 | HarmonyOS | 小程序 |
| --- | --- | --- | --- | --- | --- |
| `clipboard` 剪贴板 | ✓ | ✓ | ✓ | ✓ | — |
| `localNotifications` 本地通知 | ✓ | ✓ | ✓ | ✓ | — |
| `secureStorage` 安全存储 | ✓ Keystore | ✓ Keychain | ✓ safeStorage | ◐ 应用沙箱，非加密 | — |
| `network` 网络状态 | ✓ | ✓ | ✓ | ✓ | — |
| `barcodeScanner` 扫码 | ✓ | ✓ | — | — | — |
| `biometrics` 生物识别 | ✓ | ✓ | ◐ 仅 macOS Touch ID | — | — |
| `audioPlayer` 音频播放 | ✓ | ✓ | — | ✓ | — |
| `imagePicker` 选图 | ✓ | ✓ | ✓ | ✓ | — |
| `geolocation` 定位 | ✓ | ✓ | — | ✓ | — |
| `screen` 常亮、方向、全屏 | ✓ | ✓ | ✓ | ✓ | — |
| `haptics` 触感 | ✓ | ✓ | — | — | — |
| `privacyScreen` 防截屏 | ✓ | ✓ | ✓ | ✓ | — |
| `fileSaver` 保存文件 | ✓ | ✓ | ✓ | ✓ | — |

小程序通过 `<web-view>` 加载已部署的 HTTPS 站点。桌面端由 Electron 主进程在本机提供 Web 文件和 API 代理，支持 WebSocket；代理路径和目标地址见[配置文档](docs/config.md)。

## 热更新与发布

### 热更新（OTA）

```sh
appshell webbundle android  # ZIP
appshell webbundle desktop  # tar.gz
```

包和 `.sha256` 校验文件由你自己托管。包内的 `appshell-build.json` 记录应用 ID、环境、Web 版本、源码提交和 `sourceDirty`。客户端会拒绝跨 App、跨环境或带未提交改动的包。iOS 可以复用兼容的 Android ZIP，通过 `ios.hotUpdate.bundleAppId` 配置。

Android / iOS 只支持 `apply: "next-launch"`：原生在后台下载更新，下次冷启动切换。页面只用 `WebBundleUpdater.getInfo()` 查看状态，启动成功后调用 `notifyReady()`；连续两次冷启动未确认，客户端回退到内置版本。移动端写 `prompt` 会在校验时报错并提示迁移：改为 `next-launch`，删掉页面对 `install` / `activate` 的调用，再提高 `android.versionCode` / `ios.buildNumber` 重新发安装包。桌面保留 `next-launch` 和 `prompt`（由页面确认启用），详见[热更新文档](docs/hot-update.md)。

移动端热更新包没有数字签名。清单和 SHA-256 校验不验证发布者身份，请只用自己信任的 HTTPS 更新源。原生插件、权限和桥接层的变动，需要重新发安装包，不能靠热更新替换。

### 应用发布

Android、桌面和 HarmonyOS 在本地出包，由你自行分发。CLI 只提供两种官方上传。下面的命令适用于单环境配置；有多套环境时必须用 `--env <名称>` 指定已声明的环境。

```sh
appshell publish ios --kind app
appshell publish miniprogram --kind app --robot 1 --notes '首版'
```

- **TestFlight**：需要签名和 `APPSHELL_ASC_KEY_PATH`、`APPSHELL_ASC_KEY_ID`、`APPSHELL_ASC_ISSUER_ID`。`--dry-run` 跳过上传，但仍会构建 IPA，Xcode 自动签名可能访问 Apple。
- **微信小程序**：需要 `APPSHELL_WX_MP_KEY_PATH` 指向上传私钥，并配置上传 IP 白名单。`--dry-run` 只生成归档，不读私钥、不上传。上传的开发版仍需在微信后台管理体验版和提审。

## 本地开发

```sh
npm ci
npm run check
```

修改 `templates/` 下的原生模板后，用目标平台的 SDK 构建验证。Android 生成工程可执行 `./gradlew testDebugUnitTest` 运行对应插件的原生单元测试。

## 文档

- [配置参考](docs/config.md) · [工程生成流程](docs/design.md) · [能力与接口](docs/capabilities-v2.md) · [通用能力组](docs/capabilities-v3.md)
- [iOS 插件与签名](docs/ios-capabilities.md) · [桌面扩展](docs/desktop-extension.md) · [屏幕采集](docs/screen-capture.md)
- [热更新](docs/hot-update.md) · [HarmonyOS](docs/harmony.md) · [微信小程序](docs/miniprogram.md)
- [安全策略](SECURITY.md) · [第三方声明](THIRD-PARTY-NOTICES.md) · [更新日志](CHANGELOG.md)

给 AI 编程助手使用的操作指南见 [SKILL.md](SKILL.md)。可复制这句话给助手：`请按 SKILL.md，在 ./examples/demo 为我构建微信小程序工程 ZIP，只在本地构建，不上传。`

## English

App Shell packages an existing web app for Android, iOS, HarmonyOS, macOS, Windows, and Linux. It also generates WeChat Mini Program projects that load a deployed HTTPS site. Keep one `appshell.config.json` in your app repo; the CLI generates the native projects locally.

To try it, clone this repo, run `npm ci`, then run `node ../../bin/appshell.mjs build miniprogram` from `examples/demo`. This produces a project ZIP without a WeChat account or native SDK. The CLI selects the only configured environment automatically; projects with multiple environments must pass `--env <name>`. For Android and iOS simulator builds, see the commands in [快速开始](#快速开始).

Host web update bundles yourself. Checksums detect mismatches but do not authenticate the publisher, so use a trusted HTTPS source. The only built-in upload targets are TestFlight and WeChat development builds. All other packages are distributed by you.

## License

[MIT](LICENSE). Third-party SDKs retain their own licenses.
