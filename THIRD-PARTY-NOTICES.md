# 第三方声明

本项目以 MIT 许可发布，见 [LICENSE](LICENSE)。下面列出随仓库或生成的工程分发的第三方组件与素材。本文件不是完整的传递依赖清单，也不构成法律意见；启用能力组后从供应商下载的 SDK 仍受各自许可与条款约束。

## Gradle Wrapper

以下文件来自 Gradle，遵循 Apache License 2.0：

- `templates/android/project/gradlew`
- `templates/android/project/gradlew.bat`
- `templates/android/project/gradle/wrapper/gradle-wrapper.jar`
- `templates/android/project/gradle/wrapper/gradle-wrapper.properties`

启动脚本保留原始版权与许可声明。`gradle-wrapper.jar` 内的 `META-INF/LICENSE` 原文同时复制为 `templates/android/project/gradle/wrapper/LICENSE`，生成的 Android 工程会一并带上该文件。

- Gradle：<https://gradle.org/>
- Apache License 2.0：<https://www.apache.org/licenses/LICENSE-2.0>

## Capacitor

`@capacitor/core`、`@capacitor/cli`、`@capacitor/android`、`@capacitor/ios` 由 Capacitor 项目提供，遵循其 MIT 许可。生成的原生工程会包含 Capacitor 运行时代码。

- Capacitor：<https://capacitorjs.com/>

## 按能力组引入的供应商 SDK

启用相应能力组时，构建可能引入微信 OpenSDK、极光 / 个推及厂商推送通道、各平台系统框架等供应商组件。它们的许可、隐私清单和分发条件由各自供应商决定；使用前请向供应商确认，不要假定本项目已经审计全部依赖。

## 示例素材

`examples/` 下的图标、启动图和其他素材为本项目自制或占位用途。公开再分发前请自行核对权属。历史 CHANGELOG 中提到的内部或客户项目名称不随本仓库的 MIT 许可授予任何权利。
