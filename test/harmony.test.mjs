import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'

import { parseConfig, environment } from '../src/config.mjs'
import { stageSite, resolveToolchain, resolveSigning, verifyHap, buildHarmony, prebuildHarmony, signHap } from '../src/harmony.mjs'
import { digestDirectory, MANIFEST_FILE } from '../src/web.mjs'

const bin = fileURLToPath(new URL('../bin/appshell.mjs', import.meta.url))
const example = () => JSON.parse(fs.readFileSync(new URL('../examples/demo/appshell.config.json', import.meta.url), 'utf8'))
const multiExample = () => JSON.parse(fs.readFileSync(new URL('./fixtures/demo-multi-env/appshell.config.json', import.meta.url), 'utf8'))
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6360f8cfc0000003010100c9fe92ef0000000049454e44ae426082', 'hex')

function harmonyBlock(raw) {
  return {
    bundleName: 'com.example.shell', version: '1.2.3', versionCode: 7,
    targetSdkVersion: '26.0.0', compatibleSdkVersion: '6.1.1(24)', resources: 'appshell/harmony-res',
    web: { command: [process.execPath, 'build-web.mjs'], outDir: 'dist' },
    environments: Object.fromEntries(Object.keys(raw.environments).map(name => [name, {
      siteOrigin: `https://${name}.example.com`, buildEnv: { SITE_ENV: name },
    }])),
    apiPrefixes: ['/api'], capabilities: ['recording'], permissions: ['microphone'],
    toolchainEnv: 'APPSHELL_TEST_HARMONY_TOOLCHAIN', signing: null,
    strings: { microphoneReason: '用于录音', errorTitle: '暂时无法打开', retryLabel: '重试' },
  }
}

function withHarmony(mutate = () => {}, source = example) {
  const raw = source()
  raw.harmony = harmonyBlock(raw)
  mutate(raw)
  return raw
}

test('旧配置不写 harmony 仍通过；写了就严格校验', () => {
  assert.doesNotThrow(() => parseConfig(example(), '/repo'))
  const config = parseConfig(withHarmony(), '/repo')
  assert.equal(config.harmony.bundleName, 'com.example.shell')
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony = null }), '/repo'), /harmony: 必须是对象/)
  assert.throws(() => parseConfig(withHarmony(r => { delete r.harmony.versionCode }), '/repo'), /harmony\.versionCode: 缺失/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.extra = 1 }), '/repo'), /harmony\.extra: 未知字段/)
})

test('harmony 环境必须与全局环境一一对应，origin 必须规范 HTTPS', () => {
  assert.throws(() => parseConfig(withHarmony(r => { delete r.harmony.environments.prod }, multiExample), '/repo'), /harmony\.environments\.prod: 缺失/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.environments.test.siteOrigin = 'http://a.example.com' }), '/repo'), /siteOrigin/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.environments.test.siteOrigin = 'https://A.example.com' }), '/repo'), /规范化/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.environments.test.buildEnv.APPSHELL_ENV = 'x' }), '/repo'), /保留/)
})

test('apiPrefixes：目录前缀或单个文件路径；. / .. / 隐藏文件、查询与编码字符都拒绝', () => {
  assert.doesNotThrow(() => parseConfig(withHarmony(r => { r.harmony.apiPrefixes = ['/api', '/demo/sample.mp3'] }), '/repo'))
  for (const bad of ['/demo/../x', '/demo/./x', '/.env', '/demo/.hidden', '/a?b', '/a%2Fb', 'api', '/api/', '/a//b'])
    assert.throws(() => parseConfig(withHarmony(r => { r.harmony.apiPrefixes = [bad] }), '/repo'), /harmony\.apiPrefixes\[0\]/, bad)
})

test('全局能力是并集：未选不报错；显式选未实现的报错', () => {
  assert.doesNotThrow(() => parseConfig(withHarmony(r => { r.harmony.capabilities = []; r.harmony.permissions = [] }), '/repo'))
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.capabilities = ['wechat'] }), '/repo'), /Harmony 尚未实现 wechat/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.permissions = ['microphone', 'camera'] }), '/repo'), /Harmony 尚未实现 camera/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.capabilities = ['push'] }), '/repo'), /push 未在全局声明/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.permissions = [] }), '/repo'), /recording 需要 microphone/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.targetSdkVersion = '20.0.0' }), '/repo'), /26\.0\.0/)
  assert.throws(() => parseConfig(withHarmony(r => { r.harmony.resources = '../x' }), '/repo'), /相对路径/)
})

test('stageSite：排除隐藏文件与 source map，拒绝不安全路径与大小写冲突，摘要按实际集合', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-site-'))
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-stage-'))
  fs.mkdirSync(path.join(src, 'assets'))
  fs.mkdirSync(path.join(src, '.well-known'))
  fs.writeFileSync(path.join(src, 'index.html'), '<html></html>')
  fs.writeFileSync(path.join(src, 'assets/app-1.js'), 'x')
  fs.writeFileSync(path.join(src, 'assets/app-1.js.map'), '{}')
  fs.writeFileSync(path.join(src, '.well-known/apple-app-site-association'), '{}')
  const staged = stageSite(src, dst)
  assert.deepEqual(staged.files, ['assets/app-1.js', 'index.html'])
  assert.deepEqual(staged.excluded.sort(), ['.well-known/apple-app-site-association', 'assets/app-1.js.map'])
  assert.ok(!fs.existsSync(path.join(dst, 'assets/app-1.js.map')))
  assert.notEqual(digestDirectory(dst), digestDirectory(src))
  fs.writeFileSync(path.join(src, 'assets/bad name.js'), 'x')
  assert.throws(() => stageSite(src, dst), /不能安全打进 HAP/)
  fs.rmSync(path.join(src, 'assets/bad name.js'))
  fs.writeFileSync(path.join(src, 'assets/App-1.js'), 'y')
  if (fs.readdirSync(path.join(src, 'assets')).length === 3) assert.throws(() => stageSite(src, dst), /只差大小写/)
  fs.rmSync(path.join(src, 'assets/App-1.js'), { force: true })
  fs.symlinkSync('/etc/hosts', path.join(src, 'link'))
  assert.throws(() => stageSite(src, dst), /符号链接/)
})

test('工具链与签名只认显式环境变量指向的 JSON，字段严格', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-tools-'))
  t.after(() => { delete process.env.APPSHELL_TEST_HARMONY_TOOLCHAIN; delete process.env.APPSHELL_TEST_HARMONY_SIGN })
  const harmony = harmonyBlock(example())
  assert.throws(() => resolveToolchain(harmony), /APPSHELL_TEST_HARMONY_TOOLCHAIN 未设置/)
  for (const p of ['node/bin', 'java/bin', 'sdk']) fs.mkdirSync(path.join(dir, p), { recursive: true })
  for (const p of ['node/bin/node', 'java/bin/java', 'hvigorw', 'sign.jar']) fs.writeFileSync(path.join(dir, p), '')
  const tools = { nodeHome: path.join(dir, 'node'), sdkHome: path.join(dir, 'sdk'), hvigorw: path.join(dir, 'hvigorw'),
    javaHome: path.join(dir, 'java'), hapSignTool: path.join(dir, 'sign.jar') }
  fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify({ ...tools, extra: 'x' }))
  process.env.APPSHELL_TEST_HARMONY_TOOLCHAIN = path.join(dir, 'tools.json')
  assert.throws(() => resolveToolchain(harmony), /extra 是未知字段/)
  fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify({ ...tools, hvigorw: path.join(dir, 'missing') }))
  assert.throws(() => resolveToolchain(harmony), /hvigorw 不存在/)
  fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify(tools))
  assert.deepEqual(resolveToolchain(harmony), tools)
  assert.equal(resolveSigning(harmony), null)
  const signed = { ...harmony, signing: { configEnv: 'APPSHELL_TEST_HARMONY_SIGN' } }
  assert.throws(() => resolveSigning(signed), /APPSHELL_TEST_HARMONY_SIGN 未设置/)
})

test('release 没签名在任何构建之前失败', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-rel-'))
  t.after(() => delete process.env.APPSHELL_TEST_HARMONY_TOOLCHAIN)
  for (const p of ['node/bin', 'java/bin', 'sdk']) fs.mkdirSync(path.join(dir, p), { recursive: true })
  for (const p of ['node/bin/node', 'java/bin/java', 'hvigorw', 'sign.jar']) fs.writeFileSync(path.join(dir, p), '')
  fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify({ nodeHome: path.join(dir, 'node'), sdkHome: path.join(dir, 'sdk'),
    hvigorw: path.join(dir, 'hvigorw'), javaHome: path.join(dir, 'java'), hapSignTool: path.join(dir, 'sign.jar') }))
  process.env.APPSHELL_TEST_HARMONY_TOOLCHAIN = path.join(dir, 'tools.json')
  const config = parseConfig(withHarmony(), dir)
  await assert.rejects(buildHarmony(config, environment(config, 'test'), { type: 'release', allowDirty: false }), /release HAP 需要签名/)
  await assert.rejects(buildHarmony(config, environment(config, 'test'), { type: 'release', allowDirty: true }), /不允许 --allow-dirty/)
  assert.ok(!fs.existsSync(path.join(dir, '.appshell')), '签名前置失败不应生成任何东西')
})

test('verifyHap 校验包名、版本、内置清单与资源齐全', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hap-'))
  const harmony = harmonyBlock(example())
  const manifest = { appId: harmony.bundleName, platform: 'harmony', environment: 'test', webVersion: '1.0.1',
    sourceCommit: 'abc', sourceDirty: false, bundleSha256: 'f'.repeat(64) }
  const make = (moduleApp, packed, files) => {
    const root = fs.mkdtempSync(path.join(dir, 'h-'))
    fs.writeFileSync(path.join(root, 'module.json'), JSON.stringify({ app: moduleApp }))
    fs.mkdirSync(path.join(root, 'resources/rawfile/site'), { recursive: true })
    fs.writeFileSync(path.join(root, 'resources/rawfile/site', MANIFEST_FILE), JSON.stringify(packed))
    for (const f of files) fs.writeFileSync(path.join(root, 'resources/rawfile/site', f), 'x')
    const hap = path.join(dir, `${path.basename(root)}.hap`)
    execFileSync('zip', ['-qr', hap, '.'], { cwd: root })
    return hap
  }
  const good = { bundleName: harmony.bundleName, versionCode: 7, versionName: '1.2.3' }
  assert.doesNotThrow(() => verifyHap(make(good, manifest, ['index.html']), { harmony, manifest, files: ['index.html'] }))
  assert.throws(() => verifyHap(make({ ...good, bundleName: 'x.y' }, manifest, ['index.html']), { harmony, manifest, files: ['index.html'] }), /bundleName/)
  assert.throws(() => verifyHap(make({ ...good, versionCode: 6 }, manifest, ['index.html']), { harmony, manifest, files: ['index.html'] }), /版本号/)
  assert.throws(() => verifyHap(make(good, { ...manifest, sourceCommit: 'old' }, ['index.html']), { harmony, manifest, files: ['index.html'] }), /sourceCommit/)
  assert.throws(() => verifyHap(make(good, manifest, []), { harmony, manifest, files: ['index.html'] }), /缺少资源/)
})

function fixture(t, mutate, source = example) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-cli-harmony-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'appshell.config.json'), JSON.stringify(withHarmony(mutate, source)))
  fs.writeFileSync(path.join(root, '.gitignore'), '/.appshell/\n/dist/\n')
  fs.writeFileSync(path.join(root, 'build-web.mjs'), [
    "import fs from 'node:fs'",
    "fs.rmSync('dist', { recursive: true, force: true }); fs.mkdirSync('dist/assets', { recursive: true })",
    "fs.writeFileSync('dist/index.html', `<html>${process.env.SITE_ENV}|${process.env.APPSHELL_PLATFORM}|${process.env.APPSHELL_APP_ID}</html>`)",
    "fs.writeFileSync('dist/assets/a.js', 'x'); fs.writeFileSync('dist/assets/a.js.map', '{}')",
  ].join('\n'))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.42' }))
  fs.mkdirSync(path.join(root, 'appshell/harmony-res'), { recursive: true })
  fs.writeFileSync(path.join(root, 'appshell/harmony-res/app_icon.png'), PNG)
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']]) {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }
  return root
}

function cli(root, ...args) {
  return spawnSync(process.execPath, [bin, ...args], { cwd: root, env: { ...process.env, APPSHELL_WEB_VERSION: '1.0.42' }, encoding: 'utf8' })
}

test('CLI harmony：不适用参数、webbundle、nsh 都在构建前明确拒绝', t => {
  const root = fixture(t)
  assert.match(cli(root, 'build', 'harmony', '--env', 'test', '--type', 'debug', '--os', 'darwin').stderr, /harmony 不支持 --os/)
  assert.match(cli(root, 'build', 'harmony', '--env', 'test', '--type', 'debug', '--simulator').stderr, /harmony 不支持 --simulator/)
  assert.match(cli(root, 'webbundle', 'harmony', '--env', 'test').stderr, /尚未实现热更新包/)
  assert.ok(!fs.existsSync(path.join(root, '.appshell/harmony')))
  const nsh = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-nsh-harmony-'))
  t.after(() => fs.rmSync(nsh, { recursive: true, force: true }))
  fs.copyFileSync(new URL('../examples/nsh-hello/appshell.config.json', import.meta.url), path.join(nsh, 'appshell.config.json'))
  assert.match(cli(nsh, 'prebuild', 'harmony', '--env', 'test').stderr, /harmony 只支持 webview 引擎|需要平台参数/)
})

test('CLI harmony：未配置 harmony 段时报错，不误走其他平台', t => {
  const root = fixture(t, r => { delete r.harmony })
  const result = cli(root, 'prebuild', 'harmony', '--env', 'test')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /没有配置 harmony/)
  assert.ok(!fs.existsSync(path.join(root, '.appshell')))
})

test('prebuild harmony：不需要 SDK，生成工程、资源索引与一致的清单', async t => {
  const root = fixture(t, undefined, multiExample)
  const result = cli(root, 'prebuild', 'harmony', '--env', 'pre')
  assert.equal(result.status, 0, result.stderr)
  const dir = path.join(root, '.appshell/harmony')
  const site = path.join(dir, 'entry/src/main/resources/rawfile/site')
  assert.equal(fs.readFileSync(path.join(site, 'index.html'), 'utf8'), '<html>pre|harmony|com.example.shell</html>')
  assert.ok(!fs.existsSync(path.join(site, 'assets/a.js.map')))
  const manifest = JSON.parse(fs.readFileSync(path.join(site, MANIFEST_FILE), 'utf8'))
  assert.equal(manifest.platform, 'harmony')
  assert.equal(manifest.environment, 'pre')
  assert.deepEqual(manifest.app, { version: '1.2.3', build: 7 })
  assert.equal(manifest.webVersion, '1.0.42')
  assert.equal(manifest.sourceDirty, false)
  assert.equal(manifest.bundleSha256, digestDirectory(site))
  const bundle = fs.readFileSync(path.join(dir, 'entry/src/main/ets/generated/WebBundle.ets'), 'utf8')
  assert.match(bundle, /WEB_ORIGIN: string = "https:\/\/pre\.example\.com"/)
  assert.match(bundle, /path: "\/assets\/a\.js", resource: "site\/assets\/a\.js"/)
  assert.doesNotMatch(bundle, /a\.js\.map/)
  const info = JSON.parse(JSON.parse(bundle.match(/APP_INFO: string = (".*");/)[1]))
  assert.deepEqual(info.plugins, ['App', 'Permissions', 'WebRecording'])
  assert.deepEqual([info.platform, info.appVersion, info.build, info.siteOrigin], ['harmony', '1.2.3', 7, 'https://pre.example.com'])
  assert.ok(fs.existsSync(path.join(dir, 'entry/src/main/ets/generated/BridgeScript.ets')))
  const app = JSON.parse(fs.readFileSync(path.join(dir, 'AppScope/app.json5'), 'utf8')).app
  assert.deepEqual([app.bundleName, app.versionCode, app.versionName], ['com.example.shell', 7, '1.2.3'])
  const module = JSON.parse(fs.readFileSync(path.join(dir, 'entry/src/main/module.json5'), 'utf8')).module
  assert.ok(module.requestPermissions.some(p => p.name === 'ohos.permission.MICROPHONE'))
  assert.deepEqual(module.abilities[0].backgroundModes, ['audioRecording', 'dataTransfer'])
  const profile = JSON.parse(fs.readFileSync(path.join(dir, 'build-profile.json5'), 'utf8'))
  assert.deepEqual(profile.app.signingConfigs, [])
  assert.equal(profile.app.products[0].signingConfig, undefined, 'Hvigor 只出未签名包，签名在构建后单独做')
  // The shared template and bridge must not carry any business naming or standalone Harmony repo dependency.
  const shared = [fileURLToPath(new URL('../templates/harmony', import.meta.url)), fileURLToPath(new URL('../web/harmony.js', import.meta.url))]
  const grep = spawnSync('grep', ['-rIil', '-e', 'demo', ...shared], { encoding: 'utf8' })
  assert.equal(grep.stdout, '', `模板不应含业务命名：${grep.stdout}`)
})

test('prebuild harmony：不录音时不申请后台与麦克风', async t => {
  const root = fixture(t, r => { r.harmony.capabilities = []; r.harmony.permissions = [] })
  assert.equal(cli(root, 'prebuild', 'harmony', '--env', 'test').status, 0)
  const module = JSON.parse(fs.readFileSync(path.join(root, '.appshell/harmony/entry/src/main/module.json5'), 'utf8')).module
  assert.deepEqual(module.requestPermissions.map(p => p.name), ['ohos.permission.INTERNET'])
  assert.equal(module.abilities[0].backgroundModes, undefined)
})

test('prebuild harmony：工作区脏时拒绝，--allow-dirty 记为 dirty', async t => {
  const root = fixture(t)
  fs.writeFileSync(path.join(root, 'untracked.txt'), 'x')
  assert.match(cli(root, 'prebuild', 'harmony', '--env', 'test').stderr, /未提交改动/)
  assert.equal(cli(root, 'prebuild', 'harmony', '--env', 'test', '--allow-dirty').status, 0)
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.appshell/harmony/entry/src/main/resources/rawfile/site', MANIFEST_FILE), 'utf8'))
  assert.equal(manifest.sourceDirty, true)
  void prebuildHarmony
})

function fakeSigner(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-signer-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'java/bin'), { recursive: true })
  const java = path.join(dir, 'java/bin/java')
  fs.writeFileSync(java, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args.txt"\n${script}\n`)
  fs.chmodSync(java, 0o755)
  for (const name of ['app.p12', 'app.cer', 'app.p7b', 'in.hap']) fs.writeFileSync(path.join(dir, name), name)
  const tools = { javaHome: path.join(dir, 'java'), hapSignTool: path.join(dir, 'hap-sign-tool.jar') }
  const signing = { storeFile: path.join(dir, 'app.p12'), storePassword: 'store-secret-1', keyAlias: 'demo',
    keyPassword: 'key-secret-2', profile: path.join(dir, 'app.p7b'), certpath: path.join(dir, 'app.cer'), signAlg: 'SHA256withECDSA' }
  return { dir, tools, signing }
}

test('signHap：直接调 hap-sign-tool sign-app，参数与 Hvigor 的 localSign 一致', t => {
  // 最后一个参数是 -outFile 的值：把输入复制过去，模拟签名成功
  const { dir, tools, signing } = fakeSigner(t, 'for last; do :; done; cp "$(dirname "$last")/in.hap" "$last"')
  signHap(tools, signing, path.join(dir, 'in.hap'), path.join(dir, 'out.hap'))
  const args = fs.readFileSync(path.join(dir, 'args.txt'), 'utf8').trim().split('\n')
  const flag = name => args[args.indexOf(name) + 1]
  assert.deepEqual(args.slice(0, 5), ['-jar', tools.hapSignTool, 'sign-app', '-mode', 'localSign'])
  assert.equal(flag('-keystoreFile'), signing.storeFile)
  assert.equal(flag('-keystorePwd'), 'store-secret-1')
  assert.equal(flag('-keyAlias'), 'demo')
  assert.equal(flag('-keyPwd'), 'key-secret-2')
  assert.equal(flag('-signAlg'), 'SHA256withECDSA')
  assert.equal(flag('-profileFile'), signing.profile)
  assert.equal(flag('-appCertFile'), signing.certpath)
  assert.equal(flag('-inFile'), path.join(dir, 'in.hap'))
  assert.equal(flag('-outFile'), path.join(dir, 'out.hap'))
  assert.ok(fs.existsSync(path.join(dir, 'out.hap')))
})

test('signHap：失败时报错里不出现密码', t => {
  const { dir, tools, signing } = fakeSigner(t, 'echo "bad keystore password store-secret-1 / key-secret-2" >&2; exit 3')
  assert.throws(() => signHap(tools, signing, path.join(dir, 'in.hap'), path.join(dir, 'out.hap')), error => {
    assert.match(error.message, /HAP 签名失败.*退出码 3/s)
    assert.doesNotMatch(error.message, /store-secret-1|key-secret-2/)
    assert.match(error.message, /\*\*\*/)
    return true
  })
})

test('签名 JSON：signAlg 只收 hap-sign-tool 支持的算法', t => {
  const { dir, signing } = fakeSigner(t, 'exit 0')
  t.after(() => delete process.env.APPSHELL_TEST_HARMONY_SIGN)
  const harmony = { ...harmonyBlock(example()), signing: { configEnv: 'APPSHELL_TEST_HARMONY_SIGN' } }
  fs.writeFileSync(path.join(dir, 'signing.json'), JSON.stringify({ ...signing, signAlg: 'MD5withRSA' }))
  process.env.APPSHELL_TEST_HARMONY_SIGN = path.join(dir, 'signing.json')
  assert.throws(() => resolveSigning(harmony), /signAlg 只能是/)
  fs.writeFileSync(path.join(dir, 'signing.json'), JSON.stringify(signing))
  assert.equal(resolveSigning(harmony).keyAlias, 'demo')
})

test('debug 永远不读签名；release 在 harmony.signing 为 null 时构建前失败', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-gate-'))
  t.after(() => delete process.env.APPSHELL_TEST_HARMONY_TOOLCHAIN)
  for (const p of ['node/bin', 'java/bin', 'sdk']) fs.mkdirSync(path.join(dir, p), { recursive: true })
  for (const p of ['node/bin/node', 'java/bin/java', 'hvigorw', 'sign.jar']) fs.writeFileSync(path.join(dir, p), '')
  fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify({ nodeHome: path.join(dir, 'node'), sdkHome: path.join(dir, 'sdk'),
    hvigorw: path.join(dir, 'hvigorw'), javaHome: path.join(dir, 'java'), hapSignTool: path.join(dir, 'sign.jar') }))
  process.env.APPSHELL_TEST_HARMONY_TOOLCHAIN = path.join(dir, 'tools.json')
  // 配了签名但环境变量没设：release 在任何构建前报错
  const signed = parseConfig(withHarmony(r => { r.harmony.signing = { configEnv: 'APPSHELL_TEST_HARMONY_SIGN_UNSET' } }), dir)
  await assert.rejects(buildHarmony(signed, environment(signed, 'test'), { type: 'release', allowDirty: false }), /APPSHELL_TEST_HARMONY_SIGN_UNSET 未设置/)
  const unsigned = parseConfig(withHarmony(), dir)
  await assert.rejects(buildHarmony(unsigned, environment(unsigned, 'test'), { type: 'release', allowDirty: false }), /release HAP 需要签名/)
  assert.ok(!fs.existsSync(path.join(dir, '.appshell')))
})
