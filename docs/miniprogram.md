# 微信小程序（webview 引擎）

`miniprogram` 是 `webview` 的目标，不是第三个引擎；`nsh` 不支持它。小程序页面用 `<web-view>` 加载已经部署的 HTTPS 网站，**不会把 React/Vue 转成 WXML，也不会内置 Web dist**。

## 配置

在现有完整 webview 配置中显式增加：

```json
{
  "miniprogram": {
    "appId": "wx0123456789abcdef",
    "version": "0.1.0",
    "libVersion": "3.7.6",
    "entryPath": "/login",
    "extension": null,
    "routes": [],
    "share": null,
    "sitemap": null,
    "actions": []
  },
  "environments": {
    "test": {
      "miniprogram": {
        "siteOrigin": "https://example.com",
        "apiOrigin": "https://example.com"
      }
    }
  }
}
```

这只是新增字段片段，其余 webview 配置仍须完整。`version` 是小程序独立版本线，不读取 `app.version` 或 Web 版本环境变量。
`libVersion` 锁定基础库；`siteOrigin` 不含尾斜线、路径、查询、凭据；`apiOrigin` 供业务原生页使用，不用则写 `null`。
`entryPath` 是站内路径，可带查询/hash，拒绝 URL、协议相对地址、路径穿越、反斜线、控制字符及多层编码绕过。

`routes`、`share`、`sitemap`、`actions` 四个键必须显式写出（不用时分别写 `[]`、`null`、`null`、`[]`），见下文「纯网页小程序」。

小程序是可选目标（与 Harmony 相同的 opt-in）：不启用时顶层及每个环境的 `miniprogram` 省略或写 `null`。
启用后每个环境都必须写 `miniprogram` 对象；不启用却在某个环境写了对象会报错。不从 `desktop` 或其他环境回退。

## 命令与产物

```sh
appshell doctor miniprogram
appshell prebuild miniprogram --env test
appshell build miniprogram --env test
appshell publish miniprogram --env test --kind app --robot 1 --notes '小程序网页壳首版' --dry-run
```

- `prebuild`：生成 `.appshell/miniprogram/`，用微信开发者工具导入该目录（不是内层 `miniprogram/`）。
- `build`：再输出 `.appshell/out/<App>-miniprogram-<version>-<env>.zip` 及 `.sha256`。这是**源码工程归档，不是 wxapkg**；本地生成不需要上传密钥、微信登录或 Web 构建工具。
- `publish`：构建后用锁定的 `miniprogram-ci` 编译上传开发版本。`--robot` 是 1–30 整数，`--notes` 必须显式提供、非空且至多 1024 UTF-8 字节；不要在说明中放敏感数据。
- `--dry-run`：生成工程/归档、返回计划，不加载上传 SDK、不读取私钥、不连接微信上传。
- 无 `--type` 区分；本地 `prebuild/build` 可 `--allow-dirty`（来源清单明确记录），真实 publish 和 dry-run publish 均要求干净提交。
- 不支持 `webbundle`、`--os` 或 `--simulator`。

工程根的 `appshell-build.json` 记录 AppID、小程序版本、基础库版本、环境、源码提交、dirty、时间、工程摘要。
上传前再次核验当前源码与摘要。清单不能证明远程网站内容固定为该提交；网站有自己的部署与版本。
所有生成目录应加入业务仓库 `.gitignore`，扩展命令不能修改已跟踪源码。

### 真上传前置

1. 微信后台确认主体支持 `web-view`，配置业务域名；网页内 iframe 也受域名要求约束。
2. 下载该小程序的**代码上传私钥**，在构建机上通过单一变量指定：

   ```sh
   export APPSHELL_WX_MP_KEY_PATH=/secure/location/upload-key.example
   appshell publish miniprogram --env test --kind app --robot 1 --notes '小程序网页壳首版'
   ```

3. 设置上传出口 IP 白名单。私钥不能放在生成工程或扩展目录内，不读 AppSecret，不把凭据写入配置/包/日志。
4. 上传成功之后，在微信后台分别管理体验版、提审、审核和正式发布。**上传不等于任何一个后续状态。**

业务域名、请求/socket/upload/download 合法域名是微信控制台配置，Dimension Gate 不会自动开通。

## 纯网页小程序：固定页面路由、网页声明分享卡片、sitemap

目标是业务仓库只有网页 + 配置：已经对外发出去的小程序页面路径（小程序码、旧分享卡片、书签）继续可用，
页面内容全部由网站渲染。

### `routes`：小程序页面 → 站内路径

```json
"routes": [
  {
    "page": "pages/share/index",
    "environment": { "param": "env", "values": { "production": "prod", "preview": "pre", "test": "test" } },
    "targets": [
      { "params": { "token": "^[A-Za-z0-9_-]{20,128}$" }, "path": "/share/{token}" },
      { "params": {}, "path": "/share/demo" }
    ]
  },
  {
    "page": "pages/scan-test/index",
    "environment": "test",
    "targets": [{ "params": { "scene": "^[A-Za-z0-9_-]{20,128}$" }, "path": "/share/{scene}" }]
  }
]
```

- 每条路由生成一个与 `pages/web/index` 相同的 web-view 宿主页，注册在 `app.json`（顺序：通用页、路由页、扩展页）。
  `page` 不能是 `pages/web/*`、`env/*`、`lib/*`，不能与扩展页面、扩展文件或分包重叠。
- `targets` 按顺序匹配：`params` 里每个查询参数都存在、**URI 解码一次**后（小程序码的 `scene` 正是这样交付的）
  完整匹配正则，才选中该目标。正则必须以 `^` 开头、`$` 结尾；`path` 中的 `{名}` 与 `params` 一一对应，
  代入时 `encodeURIComponent`，代入后的路径再走与 `entryPath` 相同的安全校验。没声明的参数一律不转发。
  无参数目标总会命中，只能放最后。都不匹配时回到构建环境的 `entryPath`。
- `environment`：`null` 用构建环境；字符串固定为某个环境（如扫码页 `scan-test` 永远打开 test 站，不会查生产）；
  `{ param, values }` 按查询参数值选环境，参数缺省用构建环境，值不在表里回到入口。
  生成的 `env/config.ts` 只含构建环境和路由引用到的环境的 `siteOrigin`。**被引用环境的站点域名必须在该 AppID 的业务域名里。**
- 通用页 `pages/web/index` 仍只读 `path`，另外接受 `site`（必须是上面那些环境名之一），用于跨环境的分享卡片。

### `share`：网页声明分享卡片

web-view 页面不能直接调起转发，`wx.miniProgram.postMessage` 也只在后退、销毁、分享时交付。宿主页的约定：

- 网页在可分享状态变化时发送（离开时 `share: null`）：

  ```js
  wx.miniProgram.postMessage({ data: { type: 'appshell:share', pagePath: location.pathname,
    share: { title: '会议纪要', path: '/share/<token>', imageUrl: null } } })
  ```

  `dimension-gate/web` 的 `setMiniProgramShare(share)` 发同样的消息（需页面已加载微信 JSSDK）。
- 宿主页 `onShareAppMessage` 只在消息的 `pagePath` 等于当前 `webViewUrl` 的路径、且仍在本页加载的站点上时采用；
  `path` 重新校验，卡片路径是 `pages/web/index?path=<编码后的站内路径>`（跨环境时加 `&site=<环境名>`）；标题截到 64 字；
  `imageUrl` 只接受同站 https 地址，否则用 `share.image`。消息在分享之后才到时，用分享的 `promise` 等最多 1 秒，
  超时用通用卡片。**不会转发 `webViewUrl`、其查询参数或凭据**；没有声明的页面分享通用入口。
- `share`：`null`（不用默认分享图，微信截图）或 `{ "image": "仓库内 .jpg/.jpeg/.png" }`（≤1 MiB、普通文件、无符号链接），
  复制为工程内 `env/share-image.<后缀>`。
- **分享到朋友圈**：微信规定含 web-view 的页面不支持分享到朋友圈，朋友圈「单页模式」也禁用 web-view。
  所以用通用动作 `shareTimeline`（见下）：网页把当前卡片交给一个**不含 web-view** 的原生卡片页，由它分享到朋友圈。

### `actions`：网页可打开的通用原生页

web-view 里没有原生图片查看器、可靠的剪贴板，也不能分享到朋友圈；`actions` 显式启用壳自带的原生页（不用写 `[]`）：

| 动作 | 页面 | 网页调用 | 行为 |
| --- | --- | --- | --- |
| `previewImage` | `pages/web/preview-image/index?url=` | `wx.miniProgram.navigateTo` 或 SDK `openMiniProgramAction('previewImage', url)` | `wx.previewImage`（缩放、长按保存/转发），关闭查看器即返回；只接受无凭据的 https 地址 |
| `copyText` | `pages/web/copy-text/index?text=` | 同上，`openMiniProgramAction('copyText', text)` | `wx.setClipboardData` 后返回；至多 2048 字符、无控制字符 |
| `shareTimeline` | `pages/web/share-timeline/index?title=&path=[&image=]` | `openMiniProgramAction('shareTimeline', { title, path, imageUrl })` | 不含 web-view 的卡片页（标题、图片、应用名），开启 `shareTimeline` 与 `onShareAppMessage`，提示「右上角 ··· → 分享到朋友圈」 |

`previewImage` / `copyText` 只在**正下方是 web-view 宿主页**（通用页或路由页）时执行，分享卡片、小程序码、外部拉起直接打开时什么也不做，
只显示「返回」。参数同样只解码一次。

`shareTimeline` 的三种打开方式：

- 从 web-view 页打开（编辑态）：站点取自下面那个宿主页加载的环境，**不读查询里的 `site`**；显示卡片并开启转发 / 朋友圈。
  朋友圈卡片的 query 是 `title`、`path`、`site`（和同站图片时的 `image`），转发卡片走 `pages/web/index?path=…[&site=…]`。
- 朋友圈单页模式（场景值 1154）：只渲染静态卡片，不加载 web-view、不发请求（除卡片图片），不跳转；导航栏标题是应用名。
  微信底部的「前往小程序」在完整小程序里打开同一页。
- 正常模式且下面没有宿主页（「前往小程序」、转发卡片）：`redirectTo` 到 `pages/web/index?path=…[&site=…]`，即该站内页面；失败时保留静态卡片。

校验：`title` 去空白后 1–64 字、无控制字符；`path` 走站内路径校验；`site` 必须是生成配置里的环境；`image` 只接受该卡片站点 origin 下的 https 地址，
否则用 `share.image`（都没有就不带图，微信用默认图）。任何一项不合法都只显示「无法生成分享卡片」。

### `sitemap`

`null` 时不生成（微信默认全部允许索引）。否则 `{ "rules": [...] }`，每条规则 `action`（allow/disallow）、`page`
（已注册页面或 `*`）、`params`、`matching`（exact/inclusive/exclusive/partial，需要 `params`）、`priority` 五个键都必须写，
不用的写 `null`；生成 `sitemap.json`（省略 null 键）并在 `app.json` 写 `sitemapLocation`。

## 原生业务扩展

通用壳只拥有 `pages/web/index`；产品的分享阅读器、扫码入口等由业务仓库保持单一源码，通过命令生成扩展：

```json
{
  "extension": {
    "command": ["node", "scripts/export-miniprogram.ts"],
    "dir": ".appshell/miniprogram-extension"
  }
}
```

命令从业务仓库根运行，不经过 shell，收到 `APPSHELL_PLATFORM=miniprogram`、`APPSHELL_ENV` 和绝对路径 `APPSHELL_EXTENSION_DIR`。
它必须在 `dir` 中生成原生文件及 `appshell-extension.json`，清单的五个键全部显式提供：

```json
{
  "pages": ["pages/share/index", "pages/scan/index"],
  "subPackages": [{ "root": "media/part1", "pages": [] }],
  "window": {},
  "usingComponents": {},
  "appEntry": "lifecycle.ts"
}
```

- 页面用扩展根的相对路径，不含后缀；每页必须有 `.ts`、`.wxml`、JSON 对象 `.json`。全局 `usingComponents` 同样指向本地真实组件，组件 JSON 必须有 `component: true`。
- `subPackages` 只收 `root`、`pages`；支持资源专用分包 `pages: []`。拒绝重复/重叠 root、重复页面和位于分包内的主包页面。
- `window` 只收导航标题/背景/文字样式、导航样式、背景颜色/文字样式、`enablePullDownRefresh`、`onReachBottomDistance`；不会任意合并原生 `app.json` 字段。
- `appEntry` 没有时写 `null`；否则是 `.ts` 生命周期模块，可命名导出 `onLaunch`、`onShow`，通用 App 保留 `this` 和参数调用。**模块不能再次调用 `App()`**。根 `app.wxss` 可提供全局样式。
- 扩展根 `app.ts` / `app.js` / `app.json`、`pages/web`、生成环境和路径工具、项目配置及构建清单保留给通用壳；同名文件、隐藏文件、密钥文件、符号链接及特殊文件会被拒绝。
- 当前不支持透传 `style`、`lazyCodeLoading`、`sitemapLocation`、tabBar、插件等其他 `app.json` 能力。迁移原生项目时应明确处理这些差异，不能直接复制整个旧项目当扩展。

已有小程序应保留对外路由：
纯网页方案用 `routes` 保留（网站要先有对应页面），仍需原生页时用扩展。两者的页面不能重名。

## 容器及 Web SDK 边界

容器只允许在所选 `siteOrigin` 下加载配置入口或 `pages/web/index?path=${encodeURIComponent(sitePath)}`；
运行时只解开这一层路径参数，再用共享校验拒绝外部 URL 与多层编码穿越；不读取 `src/url` 参数。
无效外部 path 忽略并回到配置入口，加载失败提供同环境重试。没有网页声明时只分享通用入口，不复制当前网页地址、私有路径或 URL 中的凭据。
公开业务分享由网页按上面的 `appshell:share` 约定声明站内路径，禁止把登录态和短期签名 URL 放入卡片。

SDK `shellPlatform()` 通过官方标记或 UA `miniProgram` 返回 `miniprogram`；标记可能在 `WeixinJSBridgeReady` 后才出现。
微信普通内置浏览器、仅加载 JSSDK 都不等于小程序。SDK 不伪装 Capacitor，不注册原生录音/支付插件。

- 可先沿用网站已有短信登录与 Web 会话，不必为了套壳先做 `wx.login`。
- `wx.miniProgram.postMessage` 在后退/销毁/分享等特定时机才交付，**不能当实时 RPC 或音频桥**（分享卡片约定正是利用了分享时交付）。
- 网页只在小程序 web-view 里（`window.__wxjs_environment === 'miniprogram'` 或 UA 含 `miniProgram`）加载 JSSDK
  `https://res.wx.qq.com/open/js/jweixin-1.6.0.js`；普通浏览器不加载。
- web-view 内不能打开非业务域名（下载 APK、App Store 链接都打不开）；复制与看大图请用 `actions`，网页自身的剪贴板 / 长按行为须在目标微信真机验证。
- `web-view` 铺满页面并覆盖其他组件，不能叠原生录音工具栏；原生能力应跳转独立原生页面运行完整流程。
- 原生录音、会话交接、微信支付、文件下载/导出兼容不在此版本实现；浏览器 API 是否可用须在目标微信真机验证。
- 网页更新走网站部署，不走 Dimension Gate 的 WebBundle；壳和扩展变化需要重新上传。远程网页同样受微信规则约束。

## 验证状态

仓库用 `npm run check` 覆盖配置、CLI、来源/摘要、路径与扩展安全、容器生命周期、路由解析与跨环境、分享卡片约定、sitemap、SDK 平台识别、fake CI 上传。
这些不代表微信开发者工具编译、真机运行或真实上传已通过；需有资质/域名及真实上传权限后分别验收。

官方参考：[web-view](https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html)、[CI](https://developers.weixin.qq.com/miniprogram/dev/devtools/ci.html)。
