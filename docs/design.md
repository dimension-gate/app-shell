# 设计

## 目标

Web 应用通常只需要一个稳定的容器：加载自己的页面、按需提供原生能力、能独立更新网页。Dimension Gate 把这层容器做成可重复生成的构建产物：

- **配置驱动**：应用仓库只有网页、资源和一份 `appshell.config.json`。
- **原生工程即生成物**：`prebuild` 从模板生成 `.appshell/<平台>`，随时可删；同一份模板修一次，所有应用受益。
- **能力组可选编译**：`recording`、`hotUpdate`、`wechat` 等按需开关；Manifest、权限、依赖和插件登记随之增减。未启用的平台不会写入对应原生代码，网页按插件是否存在降级。
- **本地优先**：构建、打包、热更新包、Android ZIP、桌面 tar.gz 和 iOS 兼容包都在本机完成，不依赖托管制品服务。
- **官方上传单独选择**：iOS 可选上传 TestFlight，微信小程序可选上传开发版本；两者都使用应用自己的账号与凭据，`--dry-run` 跳过官方上传；微信侧不读私钥、不连接微信，iOS 侧仍会构建 IPA，Xcode 自动签名可能访问 Apple。

底座是 Capacitor（Android / iOS）与 Electron（桌面）。价值在于插件、配置、生成器和跨应用共享的修复，而不是重新实现 WebView。

## 生成过程

```
appshell build android --env test
  ├─ 校验 appshell.config.json（严格，无默认值）
  ├─ 构建 Web：web.command + buildEnv + APPSHELL_*；要求干净提交
  ├─ 写 appshell-build.json（appId / 环境 / Web 版本 / 提交 / 摘要）
  ├─ .appshell/android/
  │    ├─ node_modules/@capacitor/* → 外壳自带的 Capacitor（锁版本）
  │    ├─ templates/android/project + capabilities/<启用的组>
  │    ├─ 生成 AppShellConfig.java / AppShellPlugins.java / strings / Manifest
  │    ├─ 覆盖业务图标资源
  │    └─ cap sync android
  └─ gradlew assemble<Type> → .appshell/out/*.apk + .sha256
```

iOS 同理：生成 Xcode 工程并加入外壳 Swift 源码、包名、版本、权限文案和启用的能力组；桌面端生成 Electron 主进程与 `builder` 配置，再由 electron-builder 打包。

Android 的 Java 命名空间固定为 `cc.dimensiongate.appshell`，与安装包名无关。微信回调通过 Manifest 的 `activity-alias` 按 `${applicationId}.wxapi.*` 映射，因此不同 appId 可以共用同一份代码。

## 两种引擎

| | `webview` | `nsh` |
| --- | --- | --- |
| 界面 | 你的 Web 页面 | TSX → 原生控件 |
| 目标 | Android / iOS / HarmonyOS / 桌面 / 小程序 | Android / iOS / 桌面 / Web |
| 适合 | 已有 Web 产品，需要原生能力 | 只想用 TSX 写原生界面 |

`nsh` 引擎通过本机 `nsh` CLI 生成工程，配置见 [config.md](config.md#nsh-引擎)。热更新与官方上传命令面向 `webview`。

## 热更新

热更新包是 Web 产物加一份 `appshell-build.json` 清单。原生侧只接受同 appId、同环境、干净源码的包：

- Android / iOS：下次冷启动切换到新包，两阶段确认；连续两次启动没有确认就回退，并记住坏版本。
- 桌面：主进程下载、校验旁挂 `.sha256`、解压，页面通过本地端点或插件确认。
- 解压有大小、条目数与路径穿越限制；下载地址只接受 HTTPS。

详细契约见 [hot-update.md](hot-update.md)。

## 构建与发布边界

本仓库提供本地构建与打包。托管分发、应用商店上传不在默认路径里：

- Android 出 APK，桌面出安装包或免安装目录，iOS 出模拟器包 / IPA；需要时再自行分发。
- `publish ios --kind app` 用应用自己的 App Store Connect 密钥上传 TestFlight；`--dry-run` 仍构建 IPA 并校验密钥参数，但不上传 TestFlight；Xcode 自动签名 / 描述文件更新可能访问 Apple。
- `publish miniprogram --kind app` 用应用自己的微信上传私钥上传开发版本；`--dry-run` 不读取私钥、不连接微信。
- HarmonyOS HAP、桌面安装包和 Android APK 不上传到任何托管服务。

## 测试与验证边界

- `npm test` 覆盖配置校验、生成器、运行时模板的纯逻辑、包清单与 CLI 分支。
- 原生层行为以生成工程、目标 SDK 与设备为准。Node 单测不能证明模拟器或真机上的录音、推送、微信、屏幕共享、签名或上传已通过。
- iOS 模拟器不等于真机；HarmonyOS、微信开发者工具与各平台签名链需要在具备对应账号、证书和设备的机器上单独验收。
- 本仓库不附真实签名材料、上传密钥或商店凭据。

## 仓库结构

```
src/             CLI 与各平台生成器（Node，无构建步骤）
templates/       原生工程模板与插件源码
web/             Web SDK（index.js / index.d.ts，无依赖）
docs/            配置、能力、平台与契约
examples/        demo（可本地构建的 WebView 示例）、nsh-hello
test/            node --test
.github/         GitHub Actions（仅测试）
```
