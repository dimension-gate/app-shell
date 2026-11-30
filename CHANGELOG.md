# 更新日志

本项目从这一版开始公开；此前没有公开版本，也没有需要迁移的公开历史。

## 0.25.0 — 首个公开版本（2026-11-30）

- 本地构建：Android APK、iOS 模拟器包 / IPA、HarmonyOS HAP、桌面 dmg / exe / AppImage / 免安装目录、微信小程序工程 zip。产物统一写入 `.appshell/out/`，安装包与热更新包附带 SHA-256。
- 配置：`appshell.config.json` 只支持 `schemaVersion: 1`，字段严格校验、无默认值；不包含发布服务、发行环境或平台下发字段。
- 能力组：core、permissions、recording、hotUpdate、wechat、inAppPurchase、backgroundUpload、push、systemAudio、screenCapture、workspace、textExtract、windows、system、backgroundCall、backgroundCamera、pencilDrawing；按平台可选编译。
- 热更新：Android zip、桌面 ustar tar.gz 与 iOS 兼容包；清单校验 appId、环境、提交与 clean 状态；两阶段确认、坏包回退。最新版本接口与校验契约见 `docs/hot-update.md`。
- 官方上传（可选）：iOS TestFlight 与微信小程序开发版。使用应用自己的 ACL / 私钥；`--dry-run` 跳过官方上传；微信侧不读私钥、不连接微信，iOS 侧仍构建 IPA 且 Xcode 自动签名可能访问 Apple。
- Web SDK：`dimension-gate/web`，无运行时依赖，按平台暴露统一入口。
- 示例：`examples/demo` 使用无前端依赖的静态页面、Node 构建脚本和本地 `package.json` 版本，可直接生成本地工程与归档；`examples/nsh-hello` 演示 NSH 引擎。示例中的域名、AppID 与团队标识均为占位符。
- 许可：MIT。第三方 SDK 与素材保留各自许可。
- 验证边界：本仓库的 `npm test` 覆盖配置、生成器、模板纯逻辑与 CLI 分支；未在真机、签名链、TestFlight 或微信后台上完成验收。
