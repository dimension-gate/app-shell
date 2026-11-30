import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { toolchainProbe, discoverJava, discoverAndroidSdk, resolveJava, resolveAndroidSdk, androidBuildEnv, discoverDevEco, resolveHarmonyToolchain, devEcoTools } from '../src/toolchain.mjs'
import { harmonyToolchainShape } from '../src/harmony.mjs'
import { builderConfig, mirrorEnv, DEFAULT_ELECTRON_MIRROR, DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR } from '../src/desktop.mjs'
import { parseConfig } from '../src/config.mjs'

const HOME = '/Users/fixture'
/** Fake machine: a set of existing paths and `bin/java` → major version. */
function machine({ files = [], javas = {}, env = {}, javaHomeTool = null, pathJava = null, dirs = {} } = {}) {
  const existing = new Set(files)
  for (const [home] of Object.entries(javas)) existing.add(path.join(home, 'bin', 'java'))
  const calls = []
  const exec = (command, args) => {
    calls.push([command, ...args])
    if (command === '/usr/libexec/java_home') return javaHomeTool ? { status: 0, stdout: `${javaHomeTool}\n` } : { status: 1, stdout: '', stderr: 'Unable to find any JVMs matching version "21".' }
    if (command === 'java') return pathJava ? { status: 0, stderr: `openjdk version "${pathJava}" 2024-10-15\n` } : { status: null, error: new Error('ENOENT') }
    const home = command.replace(/\/bin\/java$/, '')
    if (javas[home]) return { status: 0, stderr: `openjdk version "${javas[home]}" 2024-10-15\nOpenJDK Runtime Environment\n` }
    return { status: null, error: new Error('ENOENT') }
  }
  if (javaHomeTool !== null) existing.add('/usr/libexec/java_home')
  return { probe: toolchainProbe({ env, home: HOME, platform: 'darwin', exists: file => existing.has(file), readdir: dir => dirs[dir] ?? [], exec }), calls }
}
const brew = '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home'
const intelBrew = '/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home'
const studio = '/Applications/Android Studio.app/Contents/jbr/Contents/Home'

test('JDK 21 discovery order: JAVA_HOME (only if 21) → java_home -v 21 → Homebrew → SDKMAN → Android Studio JBR → PATH', () => {
  const all = { '/jdk/17': '17.0.9', '/jdk/21': '21.0.5', [brew]: '21.0.4', [intelBrew]: '21.0.3', [`${HOME}/.sdkman/candidates/java/21.0.2-tem`]: '21.0.2', [studio]: '21.0.1' }
  const sdkman = { [`${HOME}/.sdkman/candidates/java`]: ['17.0.9-tem', '21.0.2-tem', 'current'] }
  assert.equal(discoverJava(machine({ javas: all, env: { JAVA_HOME: '/jdk/21' }, javaHomeTool: '/jdk/21', dirs: sdkman }).probe).via, 'JAVA_HOME=/jdk/21')
  const wrong = discoverJava(machine({ javas: all, env: { JAVA_HOME: '/jdk/17' }, javaHomeTool: '/jdk/21', dirs: sdkman }).probe)
  assert.deepEqual([wrong.javaHome, wrong.via], ['/jdk/21', '/usr/libexec/java_home -v 21'])
  assert.match(wrong.checked.join('\n'), /JAVA_HOME=\/jdk\/17：版本是 17，需要 21/)
  assert.equal(discoverJava(machine({ javas: all, dirs: sdkman }).probe).javaHome, brew)
  const { [brew]: _a, ...noArm } = all
  assert.equal(discoverJava(machine({ javas: noArm, dirs: sdkman }).probe).javaHome, intelBrew)
  const { [intelBrew]: _b, ...noBrew } = noArm
  assert.equal(discoverJava(machine({ javas: noBrew, dirs: sdkman }).probe).javaHome, `${HOME}/.sdkman/candidates/java/21.0.2-tem`)
  const onlyStudio = discoverJava(machine({ javas: { [studio]: '21.0.1' } }).probe)
  assert.deepEqual([onlyStudio.javaHome, onlyStudio.via], [studio, 'Android Studio JBR（/Applications）'])
  const oldStudio = discoverJava(machine({ javas: { [studio]: '17.0.10' }, pathJava: '21.0.6' }).probe)
  assert.deepEqual([oldStudio.javaHome, oldStudio.via], [null, 'PATH 上的 java'])
})

test('missing JDK / SDK errors list every location checked and how to install', () => {
  const { probe } = machine({ javas: { '/jdk/17': '17.0.9' }, env: { JAVA_HOME: '/jdk/17' }, pathJava: '17.0.9' })
  assert.throws(() => resolveJava(probe), error => {
    for (const piece of ['JAVA_HOME=/jdk/17：版本是 17', '/usr/libexec/java_home：不存在', `${brew}/bin/java`, '.sdkman/candidates/java/21*：没有',
      'Android Studio JBR（/Applications）', `Android Studio JBR（${HOME}/Applications）`, 'PATH 上的 java：版本是 17', 'brew install openjdk@21']) assert.ok(error.message.includes(piece), piece)
    return true
  })
  assert.throws(() => resolveAndroidSdk(machine({ env: { ANDROID_HOME: '/sdk/empty' }, files: ['/sdk/empty'] }).probe), error => {
    for (const piece of ['ANDROID_HOME=/sdk/empty：缺 platform-tools', 'ANDROID_SDK_ROOT：未设置', '~/Library/Android/sdk：不存在', 'Homebrew android-commandlinetools：不存在', 'android-commandlinetools']) assert.ok(error.message.includes(piece), piece)
    return true
  })
})

test('Android SDK order and the Gradle child environment', () => {
  const both = ['/sdk/env/platform-tools', `${HOME}/Library/Android/sdk/platform-tools`, '/opt/homebrew/share/android-commandlinetools/platform-tools']
  assert.equal(discoverAndroidSdk(machine({ files: both, env: { ANDROID_HOME: '/sdk/env' } }).probe).sdk, '/sdk/env')
  assert.equal(discoverAndroidSdk(machine({ files: both, env: { ANDROID_HOME: '/sdk/missing', ANDROID_SDK_ROOT: '/sdk/env' } }).probe).sdk, '/sdk/env')
  assert.equal(discoverAndroidSdk(machine({ files: both }).probe).sdk, `${HOME}/Library/Android/sdk`)
  assert.equal(discoverAndroidSdk(machine({ files: both.slice(2) }).probe).sdk, '/opt/homebrew/share/android-commandlinetools')
  const base = { PATH: '/usr/bin', JAVA_HOME: '/jdk/17', ANDROID_SDK_ROOT: '/sdk/stale' }
  const env = androidBuildEnv(base, machine({ javas: { '/jdk/17': '17', [brew]: '21.0.4' }, files: both.slice(1), env: base }).probe)
  assert.deepEqual(env, { PATH: '/usr/bin', JAVA_HOME: brew, ANDROID_HOME: `${HOME}/Library/Android/sdk`, ANDROID_SDK_ROOT: `${HOME}/Library/Android/sdk` })
  const pathOnly = androidBuildEnv({ JAVA_HOME: '/jdk/17' }, machine({ javas: { '/jdk/17': '17' }, pathJava: '21.0.1', files: both, env: { JAVA_HOME: '/jdk/17' } }).probe)
  assert.equal('JAVA_HOME' in pathOnly, false, 'a stale non-21 JAVA_HOME must not shadow PATH java 21 inside gradlew')
})

test('Harmony: configured local paths win when present; missing paths fall back to DevEco Studio; malformed config still fails', () => {
  const app = '/Applications/DevEco-Studio.app'
  const tools = devEcoTools(app)
  assert.deepEqual(tools, { nodeHome: `${app}/Contents/tools/node`, sdkHome: `${app}/Contents/sdk`, hvigorw: `${app}/Contents/tools/hvigor/bin/hvigorw`,
    javaHome: `${app}/Contents/jbr/Contents/Home`, hapSignTool: `${app}/Contents/sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar` })
  const devEco = [app, `${tools.nodeHome}/bin/node`, tools.sdkHome, tools.hvigorw, `${tools.javaHome}/bin/java`, tools.hapSignTool]
  const configured = { nodeHome: '/ci/node', sdkHome: '/ci/sdk', hvigorw: '/ci/hvigorw', javaHome: '/ci/jbr', hapSignTool: '/ci/sign.jar' }
  const ciFiles = ['/ci/node/bin/node', '/ci/sdk', '/ci/hvigorw', '/ci/jbr/bin/java', '/ci/sign.jar']
  const shape = value => harmonyToolchainShape(value, 'harmony toolchain JSON')
  assert.equal(resolveHarmonyToolchain(configured, { shape, probe: machine({ files: [...ciFiles, ...devEco] }).probe }), configured)
  let discovered = null
  assert.deepEqual(resolveHarmonyToolchain(configured, { shape, probe: machine({ files: devEco }).probe, onDiscovered: found => { discovered = found } }), tools)
  assert.equal(discovered, app)
  const userApp = `${HOME}/Applications/DevEco-Studio.app`, userTools = devEcoTools(userApp)
  const userFiles = [userApp, `${userTools.nodeHome}/bin/node`, userTools.sdkHome, userTools.hvigorw, `${userTools.javaHome}/bin/java`, userTools.hapSignTool]
  assert.deepEqual(resolveHarmonyToolchain(undefined, { shape, probe: machine({ files: [app, ...userFiles] }).probe }), userTools, 'an incomplete /Applications install is skipped')
  assert.throws(() => resolveHarmonyToolchain({ ...configured, extra: '/x' }, { shape, probe: machine({ files: devEco }).probe }), /未知字段/)
  assert.throws(() => resolveHarmonyToolchain({ ...configured, sdkHome: 'relative' }, { shape, probe: machine({ files: devEco }).probe }), /绝对路径/)
  assert.throws(() => resolveHarmonyToolchain(configured, { shape, probe: machine({ files: [app] }).probe }), error => {
    for (const piece of ['Harmony 工具链配置：本机缺 nodeHome（/ci/node/bin/node）', `${app}：缺 nodeHome`, `${HOME}/Applications/DevEco-Studio.app：不存在`, '安装：DevEco Studio']) assert.ok(error.message.includes(piece), piece)
    return true
  })
  assert.equal(discoverDevEco(machine().probe).tools, undefined)
})

test('Electron mirrors: npmmirror by default, the user environment always wins', () => {
  const config = parseConfig(JSON.parse(fs.readFileSync(new URL('../examples/demo/appshell.config.json', import.meta.url))), '/repo')
  assert.deepEqual(builderConfig(config, { debug: false, targets: { mac: [], win: [] } }).electronDownload, { mirror: DEFAULT_ELECTRON_MIRROR })
  assert.equal(DEFAULT_ELECTRON_MIRROR, 'https://npmmirror.com/mirrors/electron/')
  assert.deepEqual(mirrorEnv({}), { ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/' })
  assert.equal(DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR, 'https://npmmirror.com/mirrors/electron-builder-binaries/')
  for (const key of ['ELECTRON_BUILDER_BINARIES_MIRROR', 'NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR', 'npm_config_electron_builder_binaries_mirror', 'npm_package_config_electron_builder_binaries_mirror']) {
    assert.deepEqual(mirrorEnv({ [key]: 'https://mirror.example/' }), {}, key)
  }
  // @electron/get consults ELECTRON_MIRROR before electronDownload.mirror: the user's mirror wins.
  const get = fs.readFileSync(new URL('../node_modules/@electron/get/dist/cjs/artifact-utils.js', import.meta.url), 'utf8')
  const mirrorVar = get.slice(get.indexOf('function mirrorVar'), get.indexOf('async function getArtifactRemoteURL'))
  assert.ok(mirrorVar.indexOf('process.env[`ELECTRON_${snakeName.toUpperCase()}`]') > 0, 'reads ELECTRON_MIRROR')
  assert.ok(mirrorVar.indexOf('process.env[`ELECTRON_${snakeName.toUpperCase()}`]') < mirrorVar.indexOf('options[name]'), 'env before the electronDownload option')
  const desktop = fs.readFileSync(new URL('../src/desktop.mjs', import.meta.url), 'utf8')
  assert.match(desktop, /env: \{ \.\.\.baseEnv, \.\.\.mirrorEnv\(baseEnv\)/)
})
