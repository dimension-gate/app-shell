// 本地发布入口：WebView 引擎只保留 App Store Connect（TestFlight）与微信小程序上传。
// Android / 桌面安装包与热更新包用本地 build / webbundle 生成，交由用户自己的渠道分发。
import fs from 'node:fs'
import path from 'node:path'

import { buildWeb } from './web.mjs'
import { webVersion } from './config.mjs'
import { fail, log, run, outDir, artifactName, writeSha256 } from './util.mjs'
import { androidVersionCode } from './android.mjs'
import { buildIos, uploadTestFlight, ascKeyFromEnv } from './ios.mjs'
import { publishMiniprogram } from './miniprogram.mjs'

/** Tag a failure with where the upload stood, so callers can tell "before upload" from "attempted". */
function tagged(error, upload) {
  if (error && typeof error === 'object' && !error.upload) error.upload = upload
  return error
}

async function uploading(descriptor, action) {
  try {
    return { result: await action(), upload: { ...descriptor, status: 'completed' } }
  } catch (error) {
    throw tagged(error, { ...descriptor, status: 'failed' })
  }
}

/**
 * 桌面热更新包：桌面用的网页构建（与安装包里烘进去的同一种）+ 清单，打成 ustar 格式的 tar.gz。
 * 只能是 ustar：桌面端的解包器不认长名扩展（与线上约定一致）。
 */
export function buildDesktopWebBundle(config, env) {
  if (!config.desktop) fail('appshell.config.json 没有配置 desktop')
  if (!config.capabilities.includes('hotUpdate')) fail('未启用 hotUpdate 能力，不产出热更新包')
  const web = buildWeb(config, {
    platform: 'desktop', env, appId: config.desktop.appId, build: 0, allowDirty: false,
    web: config.desktop.web, buildEnv: env.desktop.buildEnv,
  })
  const version = webVersion(config)
  const target = path.join(outDir(config), artifactName(config, 'webbundle-desktop', version, env.name, '.tar.gz'))
  fs.rmSync(target, { force: true })
  run('tar', ['--format', 'ustar', '-czf', target, '-C', web.dir, '.'])
  const sha = writeSha256(target)
  log(`桌面热更新包：${target}\nSHA-256：${sha}`)
  return { file: target, version, sha256: sha }
}

/** 热更新包：Web 产物 + 外壳清单打成 zip / tar.gz。只收干净源码。 */
export function buildWebBundle(config, env, platform) {
  if (platform === 'miniprogram') fail('miniprogram 不支持 webbundle：网页走网站部署，小程序代码走微信上传')
  if (platform === 'harmony') fail('harmony 尚未实现热更新包（webbundle）')
  if (!['android', 'desktop'].includes(platform)) fail(`不支持的热更新平台 ${platform}（本地只打包 Android / 桌面）`)
  if (platform === 'desktop') return buildDesktopWebBundle(config, env)
  if (!config.capabilities.includes('hotUpdate')) fail('未启用 hotUpdate 能力，不产出热更新包')
  const web = buildWeb(config, {
    platform, env, appId: config.android.applicationId, build: androidVersionCode(config), allowDirty: false,
  })
  const version = webVersion(config)
  const target = path.join(outDir(config), artifactName(config, `webbundle-${platform}`, version, env.name, '.zip'))
  fs.rmSync(target, { force: true })
  run('zip', ['-q', '-r', '-X', target, '.'], { cwd: web.dir })
  const sha = writeSha256(target)
  log(`热更新包：${target}\nSHA-256：${sha}`)
  return { file: target, version, sha256: sha }
}

/**
 * 发布一个 WebView 目标。只支持：
 *   publish ios --kind app          → 构建 release IPA 并上传 App Store Connect（TestFlight）
 *   publish miniprogram --kind app  → 构建并上传微信开发版本
 * 其他平台 / 引擎 / kind 在构建前报错，提示改用本地 build / webbundle。
 *
 * `adapters` 让测试替换 iOS 的构建 / 上传 / 密钥解析，默认都是上面的本地实现。
 */
export async function publish(config, env, { platform, kind, dryRun, notes, robot }, adapters = {}) {
  const build = adapters.buildIos ?? buildIos
  const upload = adapters.uploadTestFlight ?? uploadTestFlight
  const ascKey = adapters.ascKeyFromEnv ?? ascKeyFromEnv

  if (config.engine !== 'webview') {
    if (config.engine === 'nsh') fail('nsh 引擎不支持 publish：请用 appshell build 生成本地安装包')
    fail(`引擎 ${config.engine} 不支持 publish`)
  }

  if (platform === 'ios') {
    if (kind !== 'app') fail('iOS 的 --kind 只能是 app（热更新请用本地 webbundle android 打兼容包）')
    // Validate the App Store Connect key before building: a missing key must not cost a full build.
    const key = ascKey()
    if (!key) fail('上传 TestFlight 需要 App Store Connect API 密钥：设置 APPSHELL_ASC_KEY_PATH / APPSHELL_ASC_KEY_ID / APPSHELL_ASC_ISSUER_ID')
    const built = await build(config, env, { type: 'release', allowDirty: false, simulator: false })
    const descriptor = {
      service: 'appStoreConnect', bundleId: config.ios.bundleId, version: config.ios.version, buildNumber: config.ios.buildNumber,
    }
    if (dryRun) {
      log(`dry-run，未上传。将传到 App Store Connect：${config.ios.bundleId} ${config.ios.version} (${config.ios.buildNumber})：${built.file}`)
      return { artifact: { file: built.file }, upload: { ...descriptor, status: 'skipped' } }
    }
    const { upload: receipt } = await uploading(descriptor, () => upload(built.file, key))
    return { artifact: { file: built.file }, upload: receipt }
  }

  if (platform === 'miniprogram') {
    if (kind !== 'app') fail('miniprogram 的 --kind 只能是 app；本地打包请用 build，网页更新使用网站部署')
    const out = await publishMiniprogram(config, env, { dryRun, notes, robot })
    const descriptor = { service: 'wechat', appId: config.miniprogram.appId, version: config.miniprogram.version, robot }
    return { ...out, upload: { ...descriptor, status: dryRun ? 'skipped' : 'completed' } }
  }

  fail(`webview 引擎不支持 publish ${platform}：只保留 publish ios --kind app 与 publish miniprogram --kind app；其他平台请用本地 build / webbundle 打包`)
}
