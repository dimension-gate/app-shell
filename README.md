# App Shell

App Shell 把已有的 Web 应用打包成 Android、iOS、HarmonyOS 和桌面应用（macOS、Windows、Linux）。你维护网页和一份 `appshell.config.json`，CLI 在本地生成原生工程。微信小程序也能生成，但它加载的是你已经部署的 HTTPS 网站，不会把网页打进包里。

## 先跑示例

需要 Node.js 22.18 或更新版本，以及 Git 和 `zip`。先生成小程序工程试试，这一步不用装原生 SDK，也不用微信账号：

```sh
git clone https://github.com/dimension-gate/app-shell.git
cd app-shell
npm ci
cd examples/demo
node ../../bin/appshell.mjs build miniprogram --env test
```

工程在 `.appshell/miniprogram/`，ZIP 在 `.appshell/out/`。想用微信开发者工具预览，需要换成自己的 AppID 和站点域名。

## 打包自己的应用

从[示例配置](examples/demo/appshell.config.json)开始，换掉网页构建命令、输出目录、应用 ID 和图标。[配置文档](docs/config.md)说明哪些字段可以留空。

如果想在自己的项目里直接用 `appshell` 命令，先在 App Shell 仓库根目录运行 `npm link`，再回到应用目录：

```sh
appshell doctor android
appshell build android --env test --type debug
appshell build ios --env test --type debug --simulator
appshell build desktop --env test --type debug
```

Android 需要 JDK 21 和 Android SDK 36；iOS 需要 macOS、Xcode 和 CocoaPods。HarmonyOS 工具链见[对应文档](docs/harmony.md)。构建前先提交应用的源码；如果只想生成原生工程，把 `build` 换成 `prebuild`，去掉 `--type` 和 `--simulator`。

录音、推送、文件访问等能力按平台启用，不是每个平台都有同一套接口。接入前可以查[能力列表](docs/capabilities-v2.md)和 [iOS 接口](docs/ios-capabilities.md)。另有一个独立的 [NSH 示例](examples/nsh-hello)。

## 更新和发布

- `appshell webbundle android --env test` 可生成 Android 热更新 ZIP；桌面用 `webbundle desktop`，输出 `.tar.gz`。包和校验文件由你自己托管，见[热更新文档](docs/hot-update.md)。
- `appshell publish ios --env prod --kind app` 构建 IPA 并上传 TestFlight，需要配置签名和 App Store Connect API 密钥。`--dry-run` 跳过上传，但 Xcode 自动签名仍可能访问 Apple。
- 微信小程序可以用 `publish miniprogram` 上传开发版。密钥、IP 白名单和参数见[小程序文档](docs/miniprogram.md)。其他安装包由你自行分发。

## Development

App Shell is a local build tool for packaging an existing web app. The [demo](examples/demo) is a plain HTML page; follow the commands above to build a WeChat Mini Program project without an account or native SDK. For changes to the CLI or templates, run `npm ci` and `npm run check` from the repository root. Native runtime changes also need testing on the target platform.

[Changelog](CHANGELOG.md) · [MIT License](LICENSE)
