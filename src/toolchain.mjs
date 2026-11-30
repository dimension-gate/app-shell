// Native toolchain discovery: one resolver shared by `appshell doctor` and the Gradle
// child environment. Every candidate is an explicit, documented location; a miss
// lists everything that was checked plus how to install, instead of a bare "not found".
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { fail } from './util.mjs'

/** Everything discovery touches, injectable so tests use a fake filesystem / fake commands. */
export function toolchainProbe({
  env = process.env, home = os.homedir(), platform = process.platform,
  exists = file => fs.existsSync(file),
  readdir = dir => { try { return fs.readdirSync(dir) } catch { return [] } },
  exec = (command, args) => spawnSync(command, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024 }),
} = {}) {
  return { env, home, platform, exists, readdir, exec }
}

function javaMajor(output) {
  const match = /version "(\d+)(?:[.\-+"])/.exec(output ?? '')
  return match ? Number(match[1]) : null
}

/** Version of `<home>/bin/java`, or a reason it cannot be used. */
function probeJavaHome(p, home) {
  const java = path.join(home, 'bin', 'java')
  if (!p.exists(java)) return { reason: `没有 ${java}` }
  const result = p.exec(java, ['-version'])
  if (result.error || result.status !== 0) return { reason: `${java} -version 运行失败` }
  const major = javaMajor(`${result.stderr ?? ''}${result.stdout ?? ''}`)
  if (major !== 21) return { reason: `版本是 ${major ?? '未知'}，需要 21` }
  return { ok: true }
}

const JAVA_INSTALL = '安装：brew install openjdk@21（或 sdk install java 21-tem / Android Studio 自带的 JBR 21），或把 JAVA_HOME 指向 JDK 21'

/**
 * JDK 21, in order: $JAVA_HOME (only if it is 21) → /usr/libexec/java_home -v 21 → Homebrew openjdk@21
 * (Apple silicon, Intel) → ~/.sdkman/candidates/java/21* → Android Studio's bundled JBR (if 21)
 * → `java` on PATH (0.19 behaviour: JAVA_HOME left unset). Returns { javaHome, via, checked } or
 * { javaHome: undefined, checked } when nothing usable exists.
 */
export function discoverJava(p = toolchainProbe()) {
  const checked = []
  const candidates = []
  if (p.env.JAVA_HOME) candidates.push({ via: `JAVA_HOME=${p.env.JAVA_HOME}`, home: p.env.JAVA_HOME })
  else checked.push('JAVA_HOME：未设置')
  const javaHomeTool = '/usr/libexec/java_home'
  if (p.exists(javaHomeTool)) {
    const result = p.exec(javaHomeTool, ['-v', '21'])
    const home = result.status === 0 ? String(result.stdout ?? '').trim() : ''
    if (home) candidates.push({ via: `${javaHomeTool} -v 21`, home })
    else checked.push(`${javaHomeTool} -v 21：没有已注册的 JDK 21`)
  } else checked.push(`${javaHomeTool}：不存在（非 macOS）`)
  for (const prefix of ['/opt/homebrew', '/usr/local']) {
    candidates.push({ via: `Homebrew openjdk@21（${prefix}）`, home: `${prefix}/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home` })
  }
  const sdkman = path.join(p.home, '.sdkman', 'candidates', 'java')
  const versions = p.readdir(sdkman).filter(name => name.startsWith('21')).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  if (!versions.length) checked.push(`${sdkman}/21*：没有`)
  for (const name of versions) candidates.push({ via: `SDKMAN ${name}`, home: path.join(sdkman, name) })
  for (const apps of ['/Applications', path.join(p.home, 'Applications')]) {
    candidates.push({ via: `Android Studio JBR（${apps}）`, home: path.join(apps, 'Android Studio.app', 'Contents', 'jbr', 'Contents', 'Home') })
  }
  for (const candidate of candidates) {
    const probe = probeJavaHome(p, candidate.home)
    if (probe.ok) return { javaHome: candidate.home, via: candidate.via, checked }
    checked.push(`${candidate.via}：${probe.reason}`)
  }
  const onPath = p.exec('java', ['-version'])
  if (!onPath.error && onPath.status === 0 && javaMajor(`${onPath.stderr ?? ''}${onPath.stdout ?? ''}`) === 21) {
    return { javaHome: null, via: 'PATH 上的 java', checked }
  }
  checked.push(onPath.error || onPath.status !== 0 ? 'PATH 上的 java：没有' : `PATH 上的 java：版本是 ${javaMajor(`${onPath.stderr ?? ''}${onPath.stdout ?? ''}`) ?? '未知'}，需要 21`)
  return { javaHome: undefined, checked }
}

const SDK_INSTALL = '安装：Android Studio → Settings → Android SDK（含 Platform-Tools 与 Android 36），或 brew install --cask android-commandlinetools 后 sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"；或把 ANDROID_HOME 指向已有 SDK'

/** Android SDK: $ANDROID_HOME / $ANDROID_SDK_ROOT → ~/Library/Android/sdk → Homebrew android-commandlinetools. Must contain platform-tools. */
export function discoverAndroidSdk(p = toolchainProbe()) {
  const checked = []
  const candidates = []
  for (const name of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    if (p.env[name]) candidates.push({ via: `${name}=${p.env[name]}`, sdk: p.env[name] })
    else checked.push(`${name}：未设置`)
  }
  candidates.push({ via: '~/Library/Android/sdk', sdk: path.join(p.home, 'Library', 'Android', 'sdk') })
  candidates.push({ via: 'Homebrew android-commandlinetools', sdk: '/opt/homebrew/share/android-commandlinetools' })
  for (const candidate of candidates) {
    if (p.exists(path.join(candidate.sdk, 'platform-tools'))) return { sdk: candidate.sdk, via: candidate.via, checked }
    checked.push(`${candidate.via}：${p.exists(candidate.sdk) ? '缺 platform-tools' : '不存在'}`)
  }
  return { sdk: undefined, checked }
}

function listing(checked) {
  return checked.map(line => `\n  - ${line}`).join('')
}

export function resolveJava(p = toolchainProbe()) {
  const found = discoverJava(p)
  if (found.javaHome === undefined) fail(`Android 构建需要 JDK 21，已检查：${listing(found.checked)}\n${JAVA_INSTALL}`)
  return found
}

export function resolveAndroidSdk(p = toolchainProbe()) {
  const found = discoverAndroidSdk(p)
  if (!found.sdk) fail(`Android 构建需要 Android SDK（含 platform-tools），已检查：${listing(found.checked)}\n${SDK_INSTALL}`)
  return found
}

/** Child environment for Gradle: the discovered JDK / SDK win over a wrong ambient JAVA_HOME. */
export function androidBuildEnv(base = process.env, p = toolchainProbe({ env: base })) {
  const java = resolveJava(p)
  const sdk = resolveAndroidSdk(p)
  const env = { ...base, ANDROID_HOME: sdk.sdk }
  if (base.ANDROID_SDK_ROOT) env.ANDROID_SDK_ROOT = sdk.sdk // AGP rejects two different SDK locations
  if (java.javaHome) env.JAVA_HOME = java.javaHome
  else delete env.JAVA_HOME // PATH java 21: a stale non-21 JAVA_HOME would win inside gradlew
  return env
}

/** Files that must exist for a Harmony toolchain. */
export function harmonyCheckPaths(tools) {
  return {
    nodeHome: path.join(tools.nodeHome, 'bin', 'node'), sdkHome: tools.sdkHome, hvigorw: tools.hvigorw,
    javaHome: path.join(tools.javaHome, 'bin', 'java'), hapSignTool: tools.hapSignTool,
  }
}

/** DevEco Studio's layout (docs/harmony.md): five toolchain paths under <app>/Contents. */
export function devEcoTools(app) {
  const contents = path.join(app, 'Contents')
  return {
    nodeHome: path.join(contents, 'tools', 'node'),
    sdkHome: path.join(contents, 'sdk'),
    hvigorw: path.join(contents, 'tools', 'hvigor', 'bin', 'hvigorw'),
    javaHome: path.join(contents, 'jbr', 'Contents', 'Home'),
    hapSignTool: path.join(contents, 'sdk', 'default', 'openharmony', 'toolchains', 'lib', 'hap-sign-tool.jar'),
  }
}

export function discoverDevEco(p = toolchainProbe()) {
  const checked = []
  for (const apps of ['/Applications', path.join(p.home, 'Applications')]) {
    const app = path.join(apps, 'DevEco-Studio.app')
    if (!p.exists(app)) { checked.push(`${app}：不存在`); continue }
    const tools = devEcoTools(app)
    const missing = Object.entries(harmonyCheckPaths(tools)).filter(([, file]) => !p.exists(file))
    if (!missing.length) return { tools, app, checked }
    checked.push(`${app}：缺 ${missing.map(([key, file]) => `${key}（${file}）`).join('、')}`)
  }
  return { tools: undefined, checked }
}

const DEVECO_INSTALL = '安装：DevEco Studio（26.0.0，含 HarmonyOS SDK）到 /Applications 或 ~/Applications'

/**
 * Resolve an optional explicit Harmony toolchain or discover an installed DevEco Studio.
 * The caller validates the supplied shape; paths missing on this machine allow discovery.
 */
export function resolveHarmonyToolchain(configured, { shape, probe = toolchainProbe(), onDiscovered = () => {} } = {}) {
  const checked = []
  if (configured !== undefined) {
    const missing = Object.entries(shape(configured)).filter(([, file]) => !probe.exists(file))
    if (!missing.length) return configured
    checked.push(`Harmony 工具链配置：本机缺 ${missing.map(([key, file]) => `${key}（${file}）`).join('、')}`)
  } else checked.push('Harmony 工具链配置：未提供')
  const found = discoverDevEco(probe)
  if (found.tools) { onDiscovered(found.app); return found.tools }
  fail(`Harmony 构建需要 DevEco Studio 工具链，已检查：${listing([...checked, ...found.checked])}\n${DEVECO_INSTALL}`)
}
