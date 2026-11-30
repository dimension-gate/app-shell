import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

import { loadConfig, environment, ConfigError, WEBVIEW_PLATFORMS, NSH_PLATFORMS } from './config.mjs'
import { prebuildHarmony, buildHarmony, doctorHarmony } from './harmony.mjs'
import { AppShellError, PACKAGE_ROOT, log, xcodeprojRuby } from './util.mjs'
import { prebuildAndroid, buildAndroid } from './android.mjs'
import { prebuildIos, buildIos } from './ios.mjs'
import { prebuildDesktop, buildDesktop } from './desktop.mjs'
import { prepareNsh, buildNsh } from './nsh.mjs'
import { prebuildMiniprogram, buildMiniprogram } from './miniprogram.mjs'
import { buildWebBundle, publish } from './publish.mjs'
import { toolchainProbe, discoverJava, discoverAndroidSdk } from './toolchain.mjs'

const COMMAND_FLAGS = {
  config: ['env'],
  doctor: [],
  prebuild: ['env', 'allow-dirty'],
  build: ['env', 'type', 'allow-dirty', 'os', 'simulator'],
  webbundle: ['env'],
  publish: ['env', 'kind', 'dry-run', 'robot', 'notes'],
}
const DOCTOR_PLATFORMS = ['android', 'ios', 'miniprogram', 'harmony']

const USAGE = `appshell — 把 Web 应用打成 Android / iOS / HarmonyOS / 桌面安装包与热更新包

用法：
  appshell config   [--env <环境>]                   校验配置并打印摘要（不含构建变量、签名或密钥）
  appshell doctor   [android|ios|miniprogram|harmony] 检查本机工具链（不联网；harmony 读当前目录的配置）
  appshell prebuild <android|ios|desktop|miniprogram> [--env <环境>] [--allow-dirty]
                                                      生成原生工程到 .appshell/<平台>
  appshell prebuild harmony [--env <环境>] [--allow-dirty]
  appshell build    <android|ios|desktop> [--env <环境>] --type debug|release [--simulator] [--os darwin|win32|linux] [--allow-dirty]
  appshell build    harmony [--env <环境>] --type debug|release [--allow-dirty]
  appshell build    miniprogram [--env <环境>] [--allow-dirty]
                                                      生成并编译，产物在 .appshell/out
  appshell webbundle <android|desktop> [--env <环境>] 只打热更新包
  appshell publish  ios [--env <环境>] --kind app [--dry-run]
                                                      构建 release IPA；上传 App Store Connect（TestFlight）
  appshell publish  miniprogram [--env <环境>] --kind app --robot <1..30> --notes <说明> [--dry-run]
                                                      使用 APPSHELL_WX_MP_KEY_PATH 上传微信开发版本

Android / 桌面安装包与热更新包只在本地产出，由用户自己的渠道分发；其他发布目标请在构建前改用本地 build / webbundle。
miniprogram（仅 webview 引擎）build 输出工程 zip，不是 wxapkg；上传不等于设体验版、提审或上线。
harmony（仅 webview 引擎）：工具链与签名只认 harmony.toolchainEnv / harmony.signing.configEnv 指向的本机 JSON。
nsh 引擎（engine: "nsh"）：prebuild / build 支持 android / ios / desktop / web，不支持发布、miniprogram 或 harmony。

配置来源：从当前目录向上查找 schemaVersion 1 的 appshell.config.json；appshell.source.json 已退役。
环境：environments 只有一套时自动使用该环境，可省略 --env；有多套时必须用 --env 指定已声明的名称。

签名与环境变量（证书在打包机上，只认环境变量；都不给就不签）：
  APPSHELL_MAC_IDENTITY / APPSHELL_MAC_KEYCHAIN / APPSHELL_WIN_CERT_SHA1
  iOS：APPSHELL_ASC_KEY_PATH / APPSHELL_ASC_KEY_ID / APPSHELL_ASC_ISSUER_ID（真机自动签名与 TestFlight 上传）
  微信：APPSHELL_WX_MP_KEY_PATH（只在真正上传时读取）`

function platformArg(positionals, command, config) {
  const platform = positionals[0]
  // nsh 引擎额外支持 web（静态站点）
  const allowed = config?.engine === 'nsh' ? NSH_PLATFORMS : WEBVIEW_PLATFORMS
  if (!allowed.includes(platform)) throw new AppShellError(`${command} 需要平台参数：${allowed.join(' / ')}`)
  return platform
}

function runNsh(command, config, env, positionals, values, allowDirty) {
  const platform = platformArg(positionals, command, config)
  if (command === 'prebuild') {
    prepareNsh(config, env, platform, { allowDirty })
    return 0
  }
  if (command === 'build') {
    if (!values.type) throw new AppShellError('build 需要 --type debug 或 --type release')
    buildNsh(config, env, platform, { type: values.type, allowDirty, simulator: Boolean(values.simulator), os: values.os })
    return 0
  }
  throw new AppShellError(`nsh 引擎不支持 ${command}：请用 build 生成本地安装包`)
}

function has(command, args) {
  return spawnSync(command, args, { stdio: 'ignore' }).status === 0
}

function javaChecks(probe) {
  const java = discoverJava(probe)
  const sdk = discoverAndroidSdk(probe)
  const missing = checked => checked.map(line => `\n    - ${line}`).join('')
  return [
    [java.javaHome === undefined ? `JDK 21：未找到，已检查：${missing(java.checked)}\n    安装：brew install openjdk@21，或把 JAVA_HOME 指向 JDK 21`
      : `JDK 21（${java.via}${java.javaHome ? `：${java.javaHome}` : ''}）`, java.javaHome !== undefined],
    [sdk.sdk ? `Android SDK（${sdk.via}：${sdk.sdk}）` : `Android SDK：未找到，已检查：${missing(sdk.checked)}\n    安装：Android Studio 的 SDK Manager，或 brew install --cask android-commandlinetools`, Boolean(sdk.sdk)],
  ]
}

function iosChecks() {
  let ruby = true
  try { xcodeprojRuby() } catch { ruby = false }
  return [['Xcode（xcodebuild）', has('xcodebuild', ['-version'])], ['CocoaPods（pod）', has('pod', ['--version'])], ['Ruby + xcodeproj gem', ruby]]
}

function miniprogramCiInstalled() {
  try {
    createRequire(path.join(PACKAGE_ROOT, 'package.json')).resolve('miniprogram-ci/package.json')
    return true
  } catch { return false }
}

function doctor(platform) {
  const checks = []
  const [major, minor] = process.versions.node.split('.').map(Number)
  checks.push(['Node ≥ 22.18', major > 22 || (major === 22 && minor >= 18)])
  checks.push(['git', has('git', ['--version'])])
  if (!platform || platform === 'android') checks.push(...javaChecks(toolchainProbe()))
  if (!platform || platform === 'ios') checks.push(...iosChecks())
  checks.push(['zip', has('zip', ['-v'])])
  if (platform === 'harmony') {
    // 直接读当前目录的配置；不为了检查工具链强制选择环境。
    try {
      checks.push(...doctorHarmony(loadConfig(process.cwd())))
    } catch (error) {
      checks.push([`配置：${error.message}`, false])
    }
  } else if (platform === 'miniprogram') {
    // Local generation needs no WeChat key; publish validates it before any build.
    checks.push(['miniprogram-ci（随 dimension-gate 锁定安装）', miniprogramCiInstalled()])
  } else {
    checks.push(['nsh（nsh 引擎用）', has('nsh', ['--version'])])
  }
  for (const [name, ok] of checks) process.stdout.write(`${ok ? '✓' : '✗'} ${name}\n`)
  return checks.every(([, ok]) => ok) ? 0 : 1
}

/** config 只打印白名单摘要：不回显构建变量、签名设置、密钥值或内部来源。 */
function configSummary(config, env) {
  return {
    schemaVersion: config.schemaVersion,
    engine: config.engine,
    app: { name: config.app.name, version: config.app.version },
    capabilities: config.capabilities ?? [],
    environment: env.name,
  }
}

export async function main(argv) {
  const [command, ...rest] = argv
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    if (rest.length) { log('help 不接受额外参数'); return 1 }
    process.stdout.write(`${USAGE}\n`)
    return 0
  }
  if (command === '--version' || command === '-V') {
    if (rest.length) { log('--version 不接受额外参数'); return 1 }
    process.stdout.write(`${JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version}\n`)
    return 0
  }
  // Unknown commands fail before any configuration read or build work.
  if (!Object.hasOwn(COMMAND_FLAGS, command)) {
    log('未知命令；用 appshell --help 查看用法')
    return 1
  }
  let parsed
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        env: { type: 'string' },
        type: { type: 'string' },
        kind: { type: 'string' },
        notes: { type: 'string' },
        robot: { type: 'string' },
        simulator: { type: 'boolean' },
        os: { type: 'string' },
        'allow-dirty': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
      },
    })
  } catch {
    log('参数错误：未知选项或参数格式错误；用 appshell --help 查看用法')
    return 1
  }
  const { values, positionals } = parsed
  try {
    const [platform] = positionals
    if (positionals.length > (command === 'config' ? 0 : 1)) throw new AppShellError(`${command} 不接受额外的位置参数`)
    if (values.robot !== undefined && (command !== 'publish' || platform !== 'miniprogram')) {
      throw new AppShellError('--robot 只用于 publish miniprogram')
    }
    for (const flag of Object.keys(values)) {
      if (!COMMAND_FLAGS[command].includes(flag)) throw new AppShellError(`${command} 不支持 --${flag}`)
    }
    if (command === 'doctor') {
      if (platform !== undefined && !DOCTOR_PLATFORMS.includes(platform)) throw new AppShellError(`doctor 平台只能是 ${DOCTOR_PLATFORMS.join(' / ')}`)
      return doctor(platform)
    }
    if (command === 'build' && platform !== 'miniprogram' && platform !== 'harmony') {
      if (values.os !== undefined && platform !== 'desktop') throw new AppShellError('--os 只用于 desktop')
      if (values.simulator && platform !== 'ios') throw new AppShellError('--simulator 只用于 iOS')
    }
    if (values.notes !== undefined && platform !== 'miniprogram') throw new AppShellError('--notes 只用于 publish miniprogram')
    const config = loadConfig(process.cwd())
    if (command === 'config') {
      const env = environment(config, values.env)
      process.stdout.write(`${JSON.stringify(configSummary(config, env), null, 2)}\n`)
      return 0
    }
    const env = environment(config, values.env)
    const allowDirty = Boolean(values['allow-dirty'])
    if (positionals[0] === 'miniprogram' && config.engine !== 'webview') throw new AppShellError('miniprogram 只支持 webview 引擎')
    if (config.engine === 'nsh') return runNsh(command, config, env, positionals, values, allowDirty)
    if (positionals[0] === 'miniprogram') {
      for (const key of ['os', 'simulator']) {
        if (values[key] !== undefined) throw new AppShellError(`miniprogram 不支持 --${key}`)
      }
      if (values.type !== undefined) throw new AppShellError('miniprogram 不使用 --type；build 生成工程归档，publish 上传开发版本')
    }
    if (values.robot !== undefined) {
      if (!/^(?:[1-9]|[12][0-9]|30)$/.test(values.robot)) throw new AppShellError('--robot 必须是 1..30 的整数')
      values.robot = Number(values.robot)
    }
    if (positionals[0] === 'harmony') {
      // Checked before any build: never fall through to another platform's branch.
      for (const key of ['os', 'simulator']) {
        if (values[key] !== undefined) throw new AppShellError(`harmony 不支持 --${key}`)
      }
      if (command === 'webbundle') throw new AppShellError('harmony 尚未实现热更新包（webbundle）')
    }
    switch (command) {
      case 'prebuild': {
        const platform = platformArg(positionals, command, config)
        if (platform === 'android') prebuildAndroid(config, env, { allowDirty, type: 'debug' })
        else if (platform === 'ios') prebuildIos(config, env, { allowDirty })
        else if (platform === 'desktop') prebuildDesktop(config, env, { allowDirty, debug: true })
        else if (platform === 'miniprogram') prebuildMiniprogram(config, env, { allowDirty })
        else if (platform === 'harmony') await prebuildHarmony(config, env, { allowDirty })
        else throw new AppShellError(`prebuild 不支持平台 ${platform}`)
        return 0
      }
      case 'build': {
        const platform = platformArg(positionals, command, config)
        if (platform === 'miniprogram') {
          buildMiniprogram(config, env, { allowDirty })
          return 0
        }
        if (!values.type) throw new AppShellError('build 需要 --type debug 或 --type release')
        if (platform === 'android') {
          buildAndroid(config, env, { type: values.type, allowDirty })
        } else if (platform === 'desktop') {
          buildDesktop(config, env, { type: values.type, allowDirty, os: values.os })
        } else if (platform === 'harmony') {
          await buildHarmony(config, env, { type: values.type, allowDirty })
        } else if (platform === 'ios') {
          buildIos(config, env, { type: values.type, allowDirty, simulator: Boolean(values.simulator) })
        } else {
          throw new AppShellError(`build 不支持平台 ${platform}`)
        }
        return 0
      }
      case 'webbundle':
        buildWebBundle(config, env, platformArg(positionals, command, config))
        return 0
      case 'publish':
        await publish(config, env, {
          platform: platformArg(positionals, command, config), kind: values.kind, dryRun: Boolean(values['dry-run']),
          notes: values.notes, robot: values.robot,
        })
        return 0
      default:
        throw new AppShellError(`未知命令 ${command}`)
    }
  } catch (error) {
    if (error instanceof AppShellError || error instanceof ConfigError) {
      log(error.message)
      return 1
    }
    throw error
  }
}
