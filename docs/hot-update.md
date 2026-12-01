# 热更新契约

热更新（能力组 `hotUpdate`）把网页产物作为独立包分发，不重新安装原生壳。CLI 只负责产出包；最新版本查询、下载和签名策略由应用自己的服务提供。

## 包

| 平台 | 文件 | 生成命令 |
| --- | --- | --- |
| Android | `.zip` | `appshell webbundle android --env <环境>` |
| 桌面 | ustar 格式 `.tar.gz` | `appshell webbundle desktop --env <环境>` |
| iOS | 与 Android 兼容的 `.zip` | 使用同一份 shell 构建；`ios.hotUpdate.bundleAppId` 指向 Android 的 `applicationId` |

三种包都必须在根目录包含 `index.html` 与 `appshell-build.json`。清单示例：

```json
{
  "schemaVersion": 1,
  "appId": "com.example.demo",
  "platform": "android-webbundle",
  "environment": "test",
  "webVersion": "1.2.3",
  "app": { "version": "1.0.0", "build": 2 },
  "sourceCommit": "0123456789abcdef0123456789abcdef01234567",
  "sourceDirty": false,
  "bundleSha256": "…",
  "builtAt": "2026-01-01T00:00:00.000Z"
}
```

原生侧接受包之前校验：清单是 schema 1、`sourceCommit` 是 40 位十六进制、`sourceDirty` 为 `false`、`appId` 与当前壳一致、`environment` 与当前构建环境一致。跨 App 或跨环境的包会被拒绝。

## 最新版本接口

配置里每个环境一条 HTTPS 地址（Android / iOS 为 `latestUrl`，桌面为相对 `apiPath` 的 `latestPath`）。GET 返回 JSON：

```json
{ "version": "1.2.3", "url": "https://cdn.example.com/web/1.2.3.zip" }
```

- `version` 必须是三段数字；没有更新时可以返回空对象或 `{ "version": "", "url": "" }`。
- `url` 可以是绝对 HTTPS 地址，也可以是相对于查询地址的路径；明文 HTTP 不会被接受。
- 同地址追加 `.sha256` 必须返回包的 SHA-256（十六进制，可带文件名前缀）。摘要不匹配的包直接丢弃。
- 桌面端在 `<apiPath><latestPath>` 上查询，格式相同。

## 两阶段确认

启用 `next-launch` 时：

1. 后台查到更新后下载、校验并解压到壳的缓存目录，记为待启用；失败静默放弃，下次启动再试。
2. 下一次冷启动切换到新包，但标记为未确认。
3. 页面正常启动后调用 `WebBundleUpdater.notifyReady()`（桌面也可以 POST `<endpointPrefix>/web-bundle-ready`）。
4. 如果连续两次冷启动都没有收到确认，壳回退到内置产物，并把该版本记为坏包，之后不再尝试。

桌面还提供本地端点：

- `GET <endpointPrefix>/web-bundle-status` → `{ pending, apply }`
- `POST <endpointPrefix>/web-bundle-apply` → 立即启用已下载的包
- `POST <endpointPrefix>/web-bundle-ready` → 确认当前包

Android / iOS 只支持 `next-launch`，不再向页面暴露 `install` / `activate`；配置里写 `prompt` 会在校验时报错并提示迁移。迁移时改为 `next-launch`，删掉页面的安装 / 激活调用，再提高 `android.versionCode` / `ios.buildNumber` 重新构建并分发原生安装包；只发 Web 包不会更新桥接。

桌面仍支持 `prompt`：不会自动切换，页面确认后调用 `apply()` / `activate()` 再 `notifyReady()`。

## 安全与边界

- 下载与最新版本查询只接受 HTTPS；完整性依赖旁挂 SHA-256，服务端应同时保证传输安全。
- 解压限制条目数、总大小和路径，拒绝 zip-slip、符号链接和越界路径。
- 清单里的 `bundleSha256` 是构建时目录摘要，原生侧还会核对下载文件的 SHA-256；两者用途不同。
- 热更新只替换 Web 产物。权限、原生插件、签名、音频会话与恢复逻辑的变更必须重新构建并安装原生包。
- 本仓库不提供托管 OTA 服务；示例地址均为 `example.com`，不会访问任何真实服务。
