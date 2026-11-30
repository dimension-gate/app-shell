import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'

import {
  prebuildMiniprogram, buildMiniprogram, publishMiniprogram, uploadMiniprogram,
  miniProgramKeyFromEnv, validateMiniProgramPath, validateMiniProgramOrigin,
} from '../src/miniprogram.mjs'
import {
  miniProgramWebUrl, resolveMiniProgramLaunch, latestMiniProgramShareMessage, defaultMiniProgramShareCard, miniProgramShareCard,
  decodeMiniProgramQuery, miniProgramActionAllowed, validateMiniProgramImageUrl, validateMiniProgramActionText,
  miniProgramWebPagePath, miniProgramTimelineCard, miniProgramTimelineQuery,
} from '../templates/miniprogram/miniprogram/lib/web-path-core.js'
import { digestDirectory } from '../src/web.mjs'
import { sha256File, TEMPLATES } from '../src/util.mjs'

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const json = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)) }
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-miniprogram-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, '.gitignore'), '.appshell/\nstaged-extension/\n')
  fs.writeFileSync(path.join(root, 'source.txt'), 'tracked\n')
  git(root, 'init', '-q')
  git(root, 'add', '.')
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  const config = {
    root, engine: 'webview', app: { name: 'Test App' },
    miniprogram: { appId: 'wx0123456789abcdef', version: '0.1.0', libVersion: '3.7.6', entryPath: '/login?source=mini#start', extension: null, routes: [], share: null, sitemap: null, actions: [] },
    // Generation must never run the Web build or leak other environment settings.
    web: { command: ['must-not-run-web-build'] },
  }
  const env = { name: 'test', miniprogram: { siteOrigin: 'https://test.example.com', apiOrigin: 'https://api.example.com' }, buildEnv: { PRIVATE_SECRET: 'not-for-the-project' } }
  return { root, config, env }
}

function extensionFixture(config, manifest = {}) {
  const dir = path.join(config.root, 'staged-extension')
  fs.mkdirSync(dir, { recursive: true })
  config.miniprogram.extension = { command: [process.execPath, '-e', 'void 0'], dir: 'staged-extension' }
  json(path.join(dir, 'appshell-extension.json'), { pages: ['pages/public/index'], subPackages: [{ root: 'assets-pack', pages: [] }], window: { navigationBarTitleText: 'Native', navigationStyle: 'custom' }, usingComponents: {}, appEntry: 'lifecycle.ts', ...manifest })
  fs.mkdirSync(path.join(dir, 'pages/public'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'app.wxss'), 'page { background: #fafafa; }\n')
  fs.writeFileSync(path.join(dir, 'pages/public/index.ts'), 'Page({})\n')
  fs.writeFileSync(path.join(dir, 'pages/public/index.wxml'), '<view>Public share</view>\n')
  json(path.join(dir, 'pages/public/index.json'), {})
  fs.writeFileSync(path.join(dir, 'lifecycle.ts'), 'export function onLaunch(options: unknown) { this.launched = options }\nexport function onShow(options: unknown) { this.shown = options }\n')
  return dir
}

function privateKey(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-wx-key-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const key = path.join(dir, 'upload.key')
  fs.writeFileSync(key, 'PRIVATE TEST MATERIAL MUST NEVER APPEAR IN ERROR OUTPUT')
  return key
}

function fakeCi() {
  const calls = []
  class Project {
    constructor(options) { this.options = options; calls.push(['project', options]) }
  }
  return { calls, ci: { Project, async upload(options) { calls.push(['upload', options]); return { ok: true } } } }
}

// Evaluate the generated host runtime the way WeChat would after TypeScript compilation:
// env/config.ts + env/routes.ts are plain data, lib/web-host.ts wires the shared core.
const generatedData = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\/\/.*\n/, '').replace(/^export default /, ''))

function pageRuntime(work, _env, pageFile = 'pages/web/index', timers = { setTimeout, clearTimeout }) {
  const root = path.join(work, 'miniprogram')
  const environment = generatedData(path.join(root, 'env/config.ts'))
  const routes = generatedData(path.join(root, 'env/routes.ts'))
  const host = stripTypeScriptTypes(fs.readFileSync(path.join(root, 'lib/web-host.ts'), 'utf8').replace(/^import .*\n/gm, '').replace(/^export function/m, 'function'))
  const pageSource = fs.readFileSync(path.join(root, pageFile + '.ts'), 'utf8')
  const relative = path.posix.relative(path.posix.dirname(pageFile), 'lib/web-host')
  assert.ok(pageSource.includes(`from '${relative.startsWith('.') ? relative : './' + relative}'`), `${pageFile} imports the shared host`)
  let page
  vm.runInNewContext(`${host}\n${stripTypeScriptTypes(pageSource.replace(/^import .*\n/gm, ''))}`, {
    Page(value) { page = value }, environment, routes, Promise, ...timers,
    resolveMiniProgramLaunch, latestMiniProgramShareMessage, defaultMiniProgramShareCard, miniProgramShareCard,
  })
  page.data = { ...page.data }
  page.setData = function (value, callback) { Object.assign(this.data, value); callback?.() }
  return page
}

test('shared path validation accepts only safe root-relative paths, preserving query/hash', () => {
  for (const value of ['/', '/login', '/share/a?x=1&y=2#details', '/%E4%BC%9A%E8%AE%AE', '/nested//child', '/search?q=a%2Fb']) {
    assert.equal(validateMiniProgramPath(value), true, value)
    assert.equal(miniProgramWebUrl('https://test.example.com', '/login', value), `https://test.example.com${value}`)
  }
  const bad = [undefined, null, {}, '', 'login', 'https://evil.example/', 'https://user:pass@evil.example/', '//evil.example', '///evil.example', '\\evil.example', '/\\evil', '/%5Cevil', '/%255cevil', '/%25255cevil', '/%2fevil', '/%252fevil', '/a/../b', '/a/./b', '/%2e%2e/b', '/a/%252e%252e/b', '/a%2f..%2fb', '/%3f/%2e%2e/secret', '/%2523/%252e%252e/secret', '/x?token=%0a', '/x#%250d', '/x%00', '/x\n', '/x%7f', '/x%25C2%2585', '/bad%', '/bad%GG', '/x?y=%2525252500', '/x?y=bad%20space', '/' + '%25'.repeat(20)]
  for (const value of bad) {
    assert.equal(validateMiniProgramPath(value), false, String(value))
    assert.throws(() => miniProgramWebUrl('https://test.example.com', '/login', value === undefined ? null : value), /Invalid/)
  }
  assert.equal(miniProgramWebUrl('https://test.example.com', '/login?x=1#top'), 'https://test.example.com/login?x=1#top')
  assert.throws(() => miniProgramWebUrl('https://test.example.com', '//evil.example'), /entryPath/)
})

test('origin validation rejects credentials, protocol changes, paths, controls, and malformed ports', () => {
  for (const value of ['https://example.com', 'https://api.example.com:8443', 'https://localhost', 'https://127.0.0.1']) assert.equal(validateMiniProgramOrigin(value), true, value)
  for (const value of [undefined, 'http://example.com', 'https://a:b@example.com', 'https://example.com/', 'https://example.com?x=1', 'https://example.com#x', 'https://example.com\\evil', 'https://example.com\n', 'https://example.com:0', 'https://example.com:65536', 'https://-bad.example', 'https://example..com', 'https://example.com%2f.evil']) {
    assert.equal(validateMiniProgramOrigin(value), false, String(value))
  }
})

test('prebuild emits native TS/WXML project, explicit public environment, and matching source/digest', t => {
  const { root, config, env } = fixture(t)
  const built = prebuildMiniprogram(config, env)
  assert.equal(built.work, path.join(root, '.appshell/miniprogram'))
  const project = readJson(path.join(built.work, 'project.config.json'))
  assert.equal(project.appid, config.miniprogram.appId)
  assert.equal(project.libVersion, '3.7.6')
  assert.equal(project.miniprogramRoot, 'miniprogram/')
  assert.deepEqual(project.setting.useCompilerPlugins, ['typescript'])
  assert.deepEqual(readJson(path.join(built.dir, 'app.json')).pages, ['pages/web/index'])
  const generated = fs.readFileSync(path.join(built.dir, 'env/config.ts'), 'utf8')
  assert.match(generated, /https:\/\/test\.example\.com/)
  assert.match(generated, /https:\/\/api\.example\.com/)
  assert.match(generated, /login\?source=mini#start/)
  assert.doesNotMatch(generated, /PRIVATE_SECRET|not-for-the-project/)
  assert.equal(built.manifest.environment, 'test')
  assert.equal(built.manifest.appId, config.miniprogram.appId)
  assert.equal(built.manifest.sourceCommit, git(root, 'rev-parse', 'HEAD'))
  assert.equal(built.manifest.sourceDirty, false)
  assert.equal(built.manifest.bundleSha256, digestDirectory(built.work))
  assert.equal(git(root, 'status', '--porcelain'), '')
  assert.equal(fs.readFileSync(path.join(built.dir, 'lib/web-path-core.ts'), 'utf8'), fs.readFileSync(path.join(TEMPLATES, 'miniprogram/miniprogram/lib/web-path-core.js'), 'utf8'))
})

test('build archives project and manifest with a verified sha256 sidecar', t => {
  const { config, env } = fixture(t)
  const built = buildMiniprogram(config, env)
  assert.match(built.file, /TestApp-miniprogram-0\.1\.0-test\.zip$/)
  assert.equal(built.sha256, sha256File(built.file))
  assert.equal(fs.readFileSync(`${built.file}.sha256`, 'utf8'), `${built.sha256}  ${path.basename(built.file)}\n`)
  const entries = execFileSync('unzip', ['-Z1', built.file], { encoding: 'utf8' })
  for (const entry of ['project.config.json', 'appshell-build.json', 'miniprogram/app.ts', 'miniprogram/env/config.ts', 'miniprogram/pages/web/index.wxml']) assert.ok(entries.includes(entry), entry)
  assert.doesNotMatch(entries, /\.git\/|\.key|\.pem/)
  const archived = JSON.parse(execFileSync('unzip', ['-p', built.file, 'appshell-build.json'], { encoding: 'utf8' }))
  assert.equal(archived.bundleSha256, built.manifest.bundleSha256)
})

test('all environments remain explicit and isolated across rebuilds', t => {
  const { config, env } = fixture(t)
  for (const name of ['test', 'pre', 'prod']) {
    const current = { ...env, name, miniprogram: { siteOrigin: `https://${name}.example.com`, apiOrigin: null } }
    const built = prebuildMiniprogram(config, current)
    const content = fs.readFileSync(path.join(built.dir, 'env/config.ts'), 'utf8')
    assert.match(content, new RegExp(`https://${name}\\.example\\.com`))
    assert.match(content, /"apiOrigin": null/)
    assert.equal(built.manifest.environment, name)
  }
})

test('missing/invalid configuration fails without defaults or filesystem generation', t => {
  const { config, env } = fixture(t)
  for (const field of ['appId', 'version', 'libVersion', 'entryPath', 'extension']) {
    const invalid = structuredClone(config); delete invalid.miniprogram[field]
    assert.throws(() => prebuildMiniprogram(invalid, env), /必须显式配置/)
  }
  for (const value of ['//evil', '/%252e%252e/x', 'https://evil']) assert.throws(() => prebuildMiniprogram({ ...config, miniprogram: { ...config.miniprogram, entryPath: value } }, env), /entryPath/)
  for (const value of ['latest', '1.2', '1.2.3-beta']) assert.throws(() => prebuildMiniprogram({ ...config, miniprogram: { ...config.miniprogram, libVersion: value } }, env), /x.y.z/)
  assert.throws(() => prebuildMiniprogram(config, { ...env, miniprogram: { siteOrigin: 'https://test.example.com' } }), /apiOrigin.*显式/)
  assert.throws(() => prebuildMiniprogram(config, { ...env, miniprogram: { ...env.miniprogram, apiOrigin: 'http://api.example.com' } }), /HTTPS origin/)
  assert.equal(fs.existsSync(path.join(config.root, '.appshell/miniprogram')), false)
})

test('dirty source requires opt-in and is traced in debug manifests', t => {
  const { root, config, env } = fixture(t)
  fs.appendFileSync(path.join(root, 'source.txt'), 'dirty\n')
  assert.throws(() => prebuildMiniprogram(config, env), /未提交/)
  assert.equal(prebuildMiniprogram(config, env, { allowDirty: true }).manifest.sourceDirty, true)
})

test('extension command receives only target coordinates, merges native pages/resources/hooks', t => {
  const { config, env } = fixture(t)
  const dir = extensionFixture(config, { usingComponents: { badge: '/components/badge/index' } })
  fs.mkdirSync(path.join(dir, 'components/badge'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'components/badge/index.ts'), 'Component({})\n')
  fs.writeFileSync(path.join(dir, 'components/badge/index.wxml'), '<view/>\n')
  json(path.join(dir, 'components/badge/index.json'), { component: true })
  config.miniprogram.extension.command = [process.execPath, '-e', "require('node:fs').writeFileSync(require('node:path').join(process.env.APPSHELL_EXTENSION_DIR, 'coordinates.json'), JSON.stringify({platform:process.env.APPSHELL_PLATFORM,environment:process.env.APPSHELL_ENV,cwd:process.cwd()}))"]
  const built = prebuildMiniprogram(config, env)
  const app = readJson(path.join(built.dir, 'app.json'))
  assert.deepEqual(app.pages, ['pages/web/index', 'pages/public/index'])
  assert.deepEqual(app.subPackages, [{ root: 'assets-pack', pages: [] }])
  assert.equal(app.window.navigationBarTitleText, 'Native')
  assert.equal(app.window.navigationStyle, 'custom')
  assert.equal(app.usingComponents.badge, '/components/badge/index')
  assert.equal(fs.existsSync(path.join(built.dir, 'appshell-extension.json')), false)
  assert.match(fs.readFileSync(path.join(built.dir, 'app.wxss'), 'utf8'), /background: #fafafa/)
  assert.deepEqual(readJson(path.join(built.dir, 'coordinates.json')), { platform: 'miniprogram', environment: 'test', cwd: fs.realpathSync(config.root) })
  const generatedApp = fs.readFileSync(path.join(built.dir, 'app.ts'), 'utf8')
  assert.match(generatedApp, /import \* as lifecycle from "\.\/lifecycle"/)
  assert.match(generatedApp, /lifecycle\.onLaunch\.call\(this, options\)/)
  let registration
  const lifecycle = { onLaunch(value) { this.launchValue = value }, onShow(value) { this.showValue = value } }
  vm.runInNewContext(stripTypeScriptTypes(generatedApp.replace(/^import .*\n/gm, '')), { App(app) { registration = app }, environment: env, lifecycle })
  registration.onLaunch({ scene: 1 }); registration.onShow({ scene: 2 })
  assert.equal(registration.launchValue.scene, 1)
  assert.equal(registration.showValue.scene, 2)
})

test('subpackages register real pages while resource-only packages may have no pages', t => {
  const { config, env } = fixture(t)
  const dir = extensionFixture(config, { subPackages: [{ root: 'pkg', pages: ['detail/index'] }, { root: 'resources', pages: [] }] })
  fs.mkdirSync(path.join(dir, 'pkg/detail'), { recursive: true })
  for (const [suffix, content] of [['.ts', 'Page({})'], ['.wxml', '<view/>'], ['.json', '{}']]) fs.writeFileSync(path.join(dir, 'pkg/detail/index' + suffix), content)
  assert.equal(readJson(path.join(prebuildMiniprogram(config, env).dir, 'app.json')).subPackages.length, 2)
  fs.rmSync(path.join(dir, 'pkg/detail/index.wxml'))
  assert.throws(() => prebuildMiniprogram(config, env), /缺少.*wxml/)
})

test('extension schemas reject unknown keys, reserved pages, traversal, incomplete files and invalid hooks', t => {
  const { config, env } = fixture(t)
  const cases = [
    { unexpected: true }, { appEntry: 'missing.ts' }, { appEntry: '../lifecycle.ts' },
    { pages: ['pages/web/index'] }, { pages: ['../outside'] }, { pages: ['missing'] },
    { pages: ['pages/public/index', 'pages/public/index'] }, { window: { unexpected: true } },
    { subPackages: [{ root: 'pkg', pages: [], unexpected: true }] },
    { subPackages: [{ root: 'pages/web', pages: [] }] },
    { subPackages: [{ root: 'pkg', pages: [] }, { root: 'pkg/nested', pages: [] }] },
    { usingComponents: { badge: 'plugin://external/component' } },
  ]
  for (const invalid of cases) {
    extensionFixture(config, invalid)
    assert.throws(() => prebuildMiniprogram(config, env), undefined, JSON.stringify(invalid))
  }
  for (const invalid of ['', '../outside', '/absolute', 'path\\child', '.git/work', '.appshell/miniprogram/extension', '.appshell/out/extension']) {
    extensionFixture(config)
    config.miniprogram.extension.dir = invalid
    assert.throws(() => prebuildMiniprogram(config, env))
  }
})

test('extension rejects reserved files, secrets, hidden files, and symlinks before copying', t => {
  const { config, env } = fixture(t)
  const dir = extensionFixture(config)
  for (const relative of ['app.ts', 'app.json', 'project.config.json', 'env/private.ts', 'pages/web/private.ts', 'private.key', 'nested/key.pem', '.env', '.git/config', 'node_modules/pkg/index.js', 'lib/web-path-core.js']) {
    const file = path.join(dir, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'secret')
    assert.throws(() => prebuildMiniprogram(config, env), /保留|敏感|相对路径/)
    fs.rmSync(file)
    // Remove empty reserved parents to isolate the next assertion.
    let parent = path.dirname(file)
    while (parent !== dir && fs.readdirSync(parent).length === 0) { fs.rmdirSync(parent); parent = path.dirname(parent) }
  }
  fs.symlinkSync(path.join(config.root, 'source.txt'), path.join(dir, 'link.ts'))
  assert.throws(() => prebuildMiniprogram(config, env), /符号链接/)
})

test('work and extension parent symlinks cannot redirect generation', t => {
  const { config, env } = fixture(t)
  fs.symlinkSync(os.tmpdir(), path.join(config.root, '.appshell'))
  assert.throws(() => prebuildMiniprogram(config, env), /符号链接/)
  fs.unlinkSync(path.join(config.root, '.appshell'))
  extensionFixture(config)
  fs.renameSync(path.join(config.root, 'staged-extension'), path.join(config.root, 'real-extension'))
  fs.symlinkSync(path.join(config.root, 'real-extension'), path.join(config.root, 'staged-extension'))
  assert.throws(() => prebuildMiniprogram(config, env), /符号链接/)
})

test('source changes and commit switches during extension preparation invalidate the build', t => {
  const { root, config, env } = fixture(t)
  extensionFixture(config)
  config.miniprogram.extension.command = [process.execPath, '-e', "require('node:fs').appendFileSync('source.txt','changed')"]
  assert.throws(() => prebuildMiniprogram(config, env), /改动了源码/)
  git(root, 'checkout', '--', 'source.txt')
  config.miniprogram.extension.command = ['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'changed commit']
  assert.throws(() => prebuildMiniprogram(config, env), /提交发生变化/)
})

test('native web page scopes launches, ignores raw src/url, retries same environment, and shares no private URL', t => {
  const { config, env } = fixture(t)
  const built = prebuildMiniprogram(config, env)
  const page = pageRuntime(built.work, env)
  const entry = 'https://test.example.com/login?source=mini#start'
  page.onLoad({ path: '/private?token=do-not-share#secret', src: 'https://evil.example', url: 'https://evil.example' })
  assert.equal(page.data.webViewUrl, 'https://test.example.com/private?token=do-not-share#secret')
  const share = page.onShareAppMessage({ webViewUrl: page.data.webViewUrl })
  assert.equal(share.path, '/pages/web/index')
  assert.doesNotMatch(JSON.stringify(share), /token|private|secret|https/)
  page.onWebError()
  assert.equal(page.data.loadError, true)
  page.onRetry()
  assert.equal(page.data.loadError, false)
  assert.equal(page.data.webViewUrl, 'https://test.example.com/private?token=do-not-share#secret')
  page.onLoad({ path: encodeURIComponent('/timeline?id=42&name=%E4%BC%9A%E8%AE%AE#detail') })
  assert.equal(page.data.webViewUrl, 'https://test.example.com/timeline?id=42&name=%E4%BC%9A%E8%AE%AE#detail')
  for (const incoming of ['https://evil.example', '//evil.example', '/%255cevil', '/%252e%252e/secret', encodeURIComponent('//evil.example'), encodeURIComponent('/%252e%252e/secret'), '%broken']) {
    page.onLoad({ path: incoming })
    assert.equal(page.data.webViewUrl, entry)
  }
  page.onLoad({ src: 'https://evil.example' })
  assert.equal(page.data.webViewUrl, entry)
  assert.equal(fs.readFileSync(path.join(built.dir, 'pages/web/index.wxml'), 'utf8').includes('binderror="onWebError"'), true)
})

test('key helper accepts only its single explicit environment variable and an existing regular file', t => {
  const key = privateKey(t)
  assert.equal(miniProgramKeyFromEnv({ APPSHELL_WX_MP_KEY_PATH: key }), key)
  assert.throws(() => miniProgramKeyFromEnv({ WECHAT_PRIVATE_KEY_PATH: key }), /APPSHELL_WX_MP_KEY_PATH/)
  assert.throws(() => miniProgramKeyFromEnv({ APPSHELL_WX_MP_KEY_PATH: key + '-missing' }), /普通文件/)
  assert.throws(() => miniProgramKeyFromEnv({ APPSHELL_WX_MP_KEY_PATH: path.dirname(key) }), /普通文件/)
  fs.symlinkSync(key, key + '-link')
  assert.throws(() => miniProgramKeyFromEnv({ APPSHELL_WX_MP_KEY_PATH: key + '-link' }), /符号链接/)
})

test('publish dry run requires explicit robot/notes but builds without key or CI calls', async t => {
  const { config, env } = fixture(t)
  const { calls, ci } = fakeCi()
  const previous = process.env.APPSHELL_WX_MP_KEY_PATH
  process.env.APPSHELL_WX_MP_KEY_PATH = '/missing-key-must-not-be-read'
  t.after(() => { if (previous === undefined) delete process.env.APPSHELL_WX_MP_KEY_PATH; else process.env.APPSHELL_WX_MP_KEY_PATH = previous })
  await assert.rejects(publishMiniprogram(config, env, { dryRun: true, ci }), /robot/)
  for (const robot of [0, 31, '1', 1.5]) await assert.rejects(publishMiniprogram(config, env, { dryRun: true, robot, ci }), /robot/)
  for (const notes of [undefined, null, '', '   ', 123]) {
    await assert.rejects(publishMiniprogram(config, env, { dryRun: true, robot: 1, notes, ci }), /显式指定 notes/)
    await assert.rejects(publishMiniprogram(config, env, { robot: 1, notes, ci }), /显式指定 notes/)
    await assert.rejects(uploadMiniprogram(config, env, { robot: 1, notes, ci }), /显式指定 notes/)
  }
  assert.equal(fs.existsSync(path.join(config.root, '.appshell/miniprogram')), false)
  await assert.rejects(publishMiniprogram(config, env, { dryRun: true, robot: 1, notes: '纪'.repeat(342), ci }), /1024/)
  const result = await publishMiniprogram(config, env, { dryRun: true, robot: 2, notes: 'Test description', ci })
  assert.equal(fs.existsSync(result.artifact.file), true)
  assert.equal(result.plan.robot, 2)
  assert.equal(result.plan.desc, 'Test description')
  assert.equal(calls.length, 0)
})

test('real publish validates key before any extension/build work and uses mocked WeChat CI', async t => {
  const { config, env } = fixture(t)
  extensionFixture(config)
  const previous = process.env.APPSHELL_WX_MP_KEY_PATH
  t.after(() => { if (previous === undefined) delete process.env.APPSHELL_WX_MP_KEY_PATH; else process.env.APPSHELL_WX_MP_KEY_PATH = previous })
  delete process.env.APPSHELL_WX_MP_KEY_PATH
  config.miniprogram.extension.command = ['must-not-execute-before-key-validation']
  await assert.rejects(publishMiniprogram(config, env, { robot: 1, notes: 'Release fixture' }), /APPSHELL_WX_MP_KEY_PATH/)
  assert.equal(fs.existsSync(path.join(config.root, '.appshell/miniprogram')), false)
  config.miniprogram.extension.command = [process.execPath, '-e', 'void 0']
  const key = privateKey(t)
  process.env.APPSHELL_WX_MP_KEY_PATH = key
  const { calls, ci } = fakeCi()
  const result = await publishMiniprogram(config, env, { robot: 3, notes: 'Release fixture', ci })
  assert.deepEqual(result.result, { ok: true })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0][1], { appid: config.miniprogram.appId, type: 'miniProgram', projectPath: result.artifact.work, privateKeyPath: key, ignores: [] })
  assert.equal(calls[1][1].version, '0.1.0')
  assert.equal(calls[1][1].desc, 'Release fixture')
  assert.equal(calls[1][1].robot, 3)
  assert.equal(calls[1][1].setting.es6, true)
})

test('upload rejects in-project keys, dirty/tampered/mismatched projects, and redacts SDK errors', async t => {
  const { config, env } = fixture(t)
  const built = buildMiniprogram(config, env)
  const key = privateKey(t)
  const { calls, ci } = fakeCi()
  fs.writeFileSync(path.join(built.work, 'upload.txt'), 'key')
  await assert.rejects(uploadMiniprogram(config, env, { work: built.work, keyPath: path.join(built.work, 'upload.txt'), robot: 1, notes: 'Upload fixture', ci }), /不能位于/)
  await assert.rejects(uploadMiniprogram(config, env, { work: built.work, keyPath: key, robot: 1, notes: 'Upload fixture', ci }), /摘要无效/)
  fs.rmSync(path.join(built.work, 'upload.txt'))
  await assert.rejects(uploadMiniprogram(config, { ...env, name: 'prod' }, { work: built.work, keyPath: key, robot: 1, notes: 'Upload fixture', ci }), /来源或摘要无效/)
  assert.equal(calls.length, 0)
  await assert.rejects(uploadMiniprogram(config, env, { work: built.work, keyPath: key, robot: 1, notes: 'Upload fixture', ci: { Project: ci.Project, async upload() { throw new Error(fs.readFileSync(key, 'utf8')) } } }), error => {
    assert.match(error.message, /密钥详情已隐藏/)
    assert.doesNotMatch(error.message, /PRIVATE TEST MATERIAL/)
    return true
  })
  fs.appendFileSync(path.join(config.root, 'source.txt'), 'dirty')
  const debug = prebuildMiniprogram(config, env, { allowDirty: true })
  await assert.rejects(uploadMiniprogram(config, env, { work: debug.work, keyPath: key, robot: 1, notes: 'Upload fixture', ci }), /来源或摘要无效/)
})

// A Demo-shaped route table: fixed public page paths keep resolving after the native pages are gone.
function routedFixture(t) {
  const fx = fixture(t)
  fx.config.environments = {
    test: { miniprogram: { siteOrigin: 'https://test.example.com', apiOrigin: null } },
    pre: { miniprogram: { siteOrigin: 'https://pre.example.com', apiOrigin: null } },
    prod: { miniprogram: { siteOrigin: 'https://prod.example.com', apiOrigin: null } },
    unused: { miniprogram: { siteOrigin: 'https://unused.example.com', apiOrigin: null } },
  }
  const token = '^[A-Za-z0-9_-]{20,128}$'
  fx.config.miniprogram.routes = [
    { page: 'pages/share/index', environment: { param: 'env', values: { production: 'prod', preview: 'pre', test: 'test' } },
      targets: [{ params: { token }, path: '/share/{token}' }, { params: {}, path: '/share/demo' }] },
    { page: 'pages/scan-preview/index', environment: 'pre', targets: [{ params: { scene: token }, path: '/share/{scene}' }] },
    { page: 'pages/deep/nested/page/index', environment: null, targets: [{ params: { q: '^.{1,40}$', id: '^[0-9]+$' }, path: '/search/{id}?q={q}' }] },
  ]
  return fx
}
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'

test('routes register fixed page paths as web-view hosts with only referenced environment origins', t => {
  const { config, env } = routedFixture(t)
  const built = prebuildMiniprogram(config, env)
  const app = readJson(path.join(built.dir, 'app.json'))
  assert.deepEqual(app.pages, ['pages/web/index', 'pages/share/index', 'pages/scan-preview/index', 'pages/deep/nested/page/index'])
  for (const page of app.pages.slice(1)) {
    for (const suffix of ['.ts', '.wxml', '.wxss', '.json']) assert.ok(fs.existsSync(path.join(built.dir, page + suffix)), page + suffix)
    assert.match(fs.readFileSync(path.join(built.dir, page + '.wxml'), 'utf8'), /bindmessage="onWebMessage"/)
  }
  assert.match(fs.readFileSync(path.join(built.dir, 'pages/deep/nested/page/index.ts'), 'utf8'), /from '\.\.\/\.\.\/\.\.\/\.\.\/lib\/web-host'/)
  const environment = generatedData(path.join(built.dir, 'env/config.ts'))
  assert.deepEqual(environment.sites, { test: 'https://test.example.com', prod: 'https://prod.example.com', pre: 'https://pre.example.com' })
  assert.equal(environment.shareImage, null)
  assert.doesNotMatch(fs.readFileSync(path.join(built.dir, 'env/config.ts'), 'utf8'), /unused\.example/)
  assert.deepEqual(Object.keys(generatedData(path.join(built.dir, 'env/routes.ts'))), ['pages/share/index', 'pages/scan-preview/index', 'pages/deep/nested/page/index'])
  assert.equal(app.sitemapLocation, undefined)
})

test('route launches decode query once, honour per-route environments, and fall back to the entry', t => {
  const { config, env } = routedFixture(t)
  const built = prebuildMiniprogram(config, env)
  const entry = 'https://test.example.com/login?source=mini#start'
  const share = pageRuntime(built.work, env, 'pages/share/index')
  const launch = query => { share.onLoad(query); return share.data.webViewUrl }
  assert.equal(launch({ token: TOKEN }), `https://test.example.com/share/${TOKEN}`)
  assert.equal(share.site, 'test')
  assert.equal(launch({ token: TOKEN, env: 'production' }), `https://prod.example.com/share/${TOKEN}`)
  assert.equal(share.site, 'prod')
  assert.equal(launch({ token: TOKEN, env: 'preview', extra: 'ignored' }), `https://pre.example.com/share/${TOKEN}`)
  assert.equal(launch({}), 'https://test.example.com/share/demo')
  assert.equal(launch({ demo: '1', env: 'test' }), 'https://test.example.com/share/demo')
  // An unknown environment value or a token outside the pattern never reaches another target silently.
  assert.equal(launch({ token: TOKEN, env: 'staging' }), entry)
  assert.equal(launch({ token: TOKEN, env: 'unused' }), entry)
  assert.equal(launch({ token: 'short' }), 'https://test.example.com/share/demo')
  assert.equal(launch({ token: `${TOKEN}/../../admin` }), 'https://test.example.com/share/demo')
  assert.equal(launch({ token: '%E0%A4%A' }), 'https://test.example.com/share/demo')
  assert.equal(launch({ src: 'https://evil.example', url: 'https://evil.example' }), 'https://test.example.com/share/demo')
  // Mini program codes deliver `scene` still URI-encoded; the scan route pins its environment.
  const scan = pageRuntime(built.work, env, 'pages/scan-preview/index')
  scan.onLoad({ scene: encodeURIComponent(TOKEN), env: 'production' })
  assert.equal(scan.data.webViewUrl, `https://pre.example.com/share/${TOKEN}`)
  scan.onLoad({})
  assert.equal(scan.data.webViewUrl, entry)
  scan.onWebError(); scan.onRetry()
  assert.equal(scan.data.webViewUrl, entry)
  // Substituted values are encoded; traversal produced by a permissive pattern is rejected.
  const search = pageRuntime(built.work, env, 'pages/deep/nested/page/index')
  search.onLoad({ id: '42', q: encodeURIComponent('a&b=c/d') })
  assert.equal(search.data.webViewUrl, 'https://test.example.com/search/42?q=a%26b%3Dc%2Fd')
  search.onLoad({ id: '42' })
  assert.equal(search.data.webViewUrl, entry)
  const raw = generatedData(path.join(built.dir, 'env/config.ts'))
  const routes = generatedData(path.join(built.dir, 'env/routes.ts'))
  routes['pages/dots/index'] = { environment: null, targets: [{ params: { segment: '^.+$' }, path: '/x/{segment}' }] }
  assert.equal(resolveMiniProgramLaunch(raw, routes, 'pages/dots/index', { segment: '..' }).url, entry)
  assert.equal(resolveMiniProgramLaunch(raw, routes, 'pages/missing/index', { segment: 'a' }).url, entry)
  // The generic page accepts only configured environment names in `site`.
  const web = pageRuntime(built.work, env)
  web.onLoad({ path: encodeURIComponent('/share/demo'), site: 'prod' })
  assert.equal(web.data.webViewUrl, 'https://prod.example.com/share/demo')
  web.onLoad({ path: encodeURIComponent('/share/demo'), site: 'unused' })
  assert.equal(web.data.webViewUrl, entry)
})

test('page-declared share cards: same page and site only, re-validated, cross-environment aware', async t => {
  const { config, env, root } = routedFixture(t)
  fs.mkdirSync(path.join(root, 'branding'), { recursive: true })
  fs.writeFileSync(path.join(root, 'branding/cover.JPG'), 'jpeg-bytes')
  git(root, 'add', '.'); git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'cover')
  config.miniprogram.share = { image: 'branding/cover.JPG' }
  const built = prebuildMiniprogram(config, env)
  assert.equal(fs.readFileSync(path.join(built.dir, 'env/share-image.jpg'), 'utf8'), 'jpeg-bytes')
  const pending = []
  const timers = { setTimeout: callback => { pending.push(callback); return pending.length }, clearTimeout: id => { pending[id - 1] = null } }
  const page = pageRuntime(built.work, env, 'pages/share/index', timers)
  page.onLoad({ token: TOKEN, env: 'production' })
  const webViewUrl = `https://prod.example.com/share/${TOKEN}?from=card#top`
  const message = (share, pagePath = `/share/${TOKEN}`) => ({ type: 'appshell:share', pagePath, share })
  // No declaration: the generic entry card with the configured image, never the current URL.
  const generic = page.onShareAppMessage({ webViewUrl })
  assert.equal(generic.path, '/pages/web/index')
  assert.equal(generic.title, 'Test App')
  assert.equal(generic.imageUrl, '/env/share-image.jpg')
  assert.doesNotMatch(JSON.stringify({ ...generic, promise: undefined }), new RegExp(TOKEN))
  pending.forEach(callback => callback?.())
  assert.deepEqual(await generic.promise, { title: 'Test App', path: '/pages/web/index', imageUrl: '/env/share-image.jpg' })
  // Declared after the share starts (delivered with the share): the promise resolves with the card.
  const late = page.onShareAppMessage({ webViewUrl })
  page.onWebMessage({ detail: { data: ['noise', message({ title: '  会议纪要  ', path: `/share/${TOKEN}`, imageUrl: 'https://evil.example/x.png' })] } })
  assert.deepEqual(await late.promise, { title: '会议纪要', path: `/pages/web/index?path=${encodeURIComponent(`/share/${TOKEN}`)}&site=prod`, imageUrl: '/env/share-image.jpg' })
  // Already known: returned synchronously; same-origin page image kept.
  page.onWebMessage({ detail: { data: [message({ title: 'x'.repeat(80), path: '/share/demo', imageUrl: 'https://prod.example.com/og.png' })] } })
  const known = page.onShareAppMessage({ webViewUrl })
  assert.equal(known.promise, undefined)
  assert.equal(known.title.length, 64)
  assert.equal(known.imageUrl, 'https://prod.example.com/og.png')
  // A stale declaration from another page, another origin, or an unsafe path is ignored.
  for (const url of ['https://prod.example.com/other', `https://test.example.com/share/${TOKEN}`, undefined]) {
    assert.equal(page.onShareAppMessage({ webViewUrl: url }).path, '/pages/web/index')
  }
  page.onWebMessage({ detail: { data: [message({ title: 'bad', path: '//evil.example/share' })] } })
  assert.equal(page.onShareAppMessage({ webViewUrl }).path, '/pages/web/index')
  page.onWebMessage({ detail: { data: [message(null)] } })
  assert.equal(page.onShareAppMessage({ webViewUrl }).path, '/pages/web/index')
  // On the build environment the card carries no site parameter.
  const local = pageRuntime(built.work, env, 'pages/share/index', timers)
  local.onLoad({ token: TOKEN })
  local.onWebMessage({ detail: { data: [message({ title: 'T', path: `/share/${TOKEN}`, imageUrl: null })] } })
  assert.equal(local.onShareAppMessage({ webViewUrl: `https://test.example.com/share/${TOKEN}` }).path, `/pages/web/index?path=${encodeURIComponent(`/share/${TOKEN}`)}`)
  assert.equal(latestMiniProgramShareMessage('not-array'), undefined)
  assert.equal(latestMiniProgramShareMessage([{ type: 'appshell:share', share: {} }]), undefined)
  assert.deepEqual(defaultMiniProgramShareCard({ appName: 'A', shareImage: null }), { title: 'A', path: '/pages/web/index' })
  assert.equal(miniProgramShareCard({ appName: 'A', environment: 'test', sites: {}, shareImage: null }, 'test', message({ path: '/x' }), 'https://x'), null)
})

test('share image and sitemap are generated strictly from configuration', t => {
  const { config, env, root } = routedFixture(t)
  config.miniprogram.sitemap = { rules: [
    { action: 'disallow', page: 'pages/share/index', params: null, matching: null, priority: null },
    { action: 'disallow', page: 'pages/web/index', params: ['path'], matching: 'inclusive', priority: 2 },
    { action: 'allow', page: '*', params: null, matching: null, priority: null },
  ] }
  const built = prebuildMiniprogram(config, env)
  assert.equal(readJson(path.join(built.dir, 'app.json')).sitemapLocation, 'sitemap.json')
  assert.deepEqual(readJson(path.join(built.dir, 'sitemap.json')), { rules: [
    { action: 'disallow', page: 'pages/share/index' },
    { action: 'disallow', page: 'pages/web/index', params: ['path'], matching: 'inclusive', priority: 2 },
    { action: 'allow', page: '*' },
  ] })
  config.miniprogram.sitemap.rules[0].page = 'pages/unknown/index'
  assert.throws(() => prebuildMiniprogram(config, env), /未注册的页面/)
  config.miniprogram.sitemap.rules[0].page = 'pages/share/index'
  for (const image of ['missing.jpg', 'cover.gif', '../outside.jpg']) {
    config.miniprogram.share = { image }
    assert.throws(() => prebuildMiniprogram(config, env), /share\.image/, image)
  }
  fs.writeFileSync(path.join(root, 'big.png'), Buffer.alloc(1024 * 1024 + 1))
  fs.symlinkSync(path.join(root, 'source.txt'), path.join(root, 'link.png'))
  for (const image of ['big.png', 'link.png']) {
    config.miniprogram.share = { image }
    assert.throws(() => prebuildMiniprogram(config, env, { allowDirty: true }), /share\.image|符号链接/, image)
  }
})

test('route configuration rejects ambiguity, unsafe templates, unknown environments and page conflicts', t => {
  const { config, env } = routedFixture(t)
  const base = structuredClone(config.miniprogram.routes)
  const token = '^[A-Za-z0-9]{8}$'
  const cases = [
    [{ page: 'pages/web/index', environment: null, targets: [{ params: {}, path: '/' }] }, /保留/],
    [{ page: 'lib/x', environment: null, targets: [{ params: {}, path: '/' }] }, /保留/],
    [{ page: 'pages/share/index', environment: null, targets: [{ params: {}, path: '/' }] }, /重复/],
    [{ page: 'pages/a/index', environment: 'staging', targets: [{ params: {}, path: '/' }] }, /已配置的环境名/],
    [{ page: 'pages/a/index', environment: { param: 'env', values: {} }, targets: [{ params: {}, path: '/' }] }, /非空对象/],
    [{ page: 'pages/a/index', environment: null, targets: [] }, /目标/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: {}, path: '/a' }, { params: { id: token }, path: '/b/{id}' }] }, /放在最后/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: { id: 'abc' }, path: '/b/{id}' }] }, /\^ 开头/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: { id: '^(unclosed$' }, path: '/b/{id}' }] }, /有效的正则/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: { id: token }, path: '/b' }] }, /必须在 path 中使用/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: {}, path: '/b/{id}' }] }, /没有在 params 中声明/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: { id: token }, path: '/b/{id}/{id}' }] }, /只能出现一次/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: { id: token }, path: 'https://evil.example/{id}' }] }, /安全站内路径/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: {}, path: '/a/../b' }] }, /安全站内路径/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: {}, path: '/a/{' }] }, /安全站内路径/],
    [{ page: 'pages/a/index', environment: null, targets: [{ params: {}, path: '/a' }], extra: true }, /未知字段/],
    [{ page: 'pages/a/index', targets: [{ params: {}, path: '/a' }] }, /environment: 必须显式配置/],
  ]
  for (const [route, error] of cases) {
    config.miniprogram.routes = [...structuredClone(base), route]
    assert.throws(() => prebuildMiniprogram(config, env), error, JSON.stringify(route))
  }
  config.miniprogram.routes = base
  for (const key of ['routes', 'share', 'sitemap']) {
    const invalid = structuredClone(config); delete invalid.miniprogram[key]
    assert.throws(() => prebuildMiniprogram(invalid, env), /必须显式配置/)
  }
  // Extension pages, files and subpackages cannot shadow a generated route host.
  const dir = extensionFixture(config, { pages: ['pages/public/index', 'pages/share/index'] })
  assert.throws(() => prebuildMiniprogram(config, env), /路由页面冲突|扩展页面冲突/)
  extensionFixture(config, { subPackages: [{ root: 'pages/scan-preview', pages: [] }] })
  assert.throws(() => prebuildMiniprogram(config, env), /分包/)
  extensionFixture(config)
  fs.mkdirSync(path.join(dir, 'pages/share'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pages/share/index.wxss'), 'page {}')
  assert.throws(() => prebuildMiniprogram(config, env), /路由页面冲突/)
  fs.rmSync(path.join(dir, 'pages/share'), { recursive: true })
  assert.deepEqual(readJson(path.join(prebuildMiniprogram(config, env).dir, 'app.json')).pages.slice(0, 5), ['pages/web/index', 'pages/share/index', 'pages/scan-preview/index', 'pages/deep/nested/page/index', 'pages/public/index'])
})

// Generated action pages run against a fake wx; they only act when a web-view host is directly below.
function actionRuntime(work, page, stack, scene = 1001) {
  const root = path.join(work, 'miniprogram')
  const routes = generatedData(path.join(root, 'env/routes.ts'))
  const environment = generatedData(path.join(root, 'env/config.ts'))
  const calls = []
  const wx = {
    previewImage(options) { calls.push(['previewImage', options]); if (options.urls[0].includes('fail')) options.fail() },
    setClipboardData(options) { calls.push(['setClipboardData', options.data]); options[options.data.includes('fail') ? 'fail' : 'success']() },
    navigateBack(options) { calls.push(['navigateBack', options.delta]) },
    getEnterOptionsSync() { return { scene } },
    showShareMenu(options) { calls.push(['showShareMenu', [...options.menus]]) },
    setNavigationBarTitle(options) { calls.push(['setNavigationBarTitle', options.title]) },
    redirectTo(options) { calls.push(['redirectTo', options.url]); if (options.url.includes('fail')) options.fail?.() },
  }
  let registered
  // Strip the (multi-line) import block; the shared core functions are injected below.
  const source = fs.readFileSync(path.join(root, page + '.ts'), 'utf8').replace(/^import [\s\S]*? from .*\n/gm, '')
  vm.runInNewContext(stripTypeScriptTypes(source), {
    Page(value) { registered = value }, wx, routes, environment, getCurrentPages: () => stack,
    decodeMiniProgramQuery, miniProgramActionAllowed, validateMiniProgramImageUrl, validateMiniProgramActionText,
    miniProgramWebPagePath, miniProgramTimelineCard, miniProgramTimelineQuery, defaultMiniProgramShareCard,
  })
  registered.data = { ...registered.data }
  registered.setData = function (value) { Object.assign(this.data, value) }
  return { page: registered, calls }
}

test('generic native actions are opt-in, live under pages/web, and run only above a web-view host', t => {
  const { config, env } = routedFixture(t)
  let built = prebuildMiniprogram(config, env)
  assert.equal(fs.existsSync(path.join(built.dir, 'pages/web/preview-image')), false)
  config.miniprogram.actions = ['previewImage', 'copyText']
  built = prebuildMiniprogram(config, env)
  assert.deepEqual(readJson(path.join(built.dir, 'app.json')).pages.slice(0, 4), ['pages/web/index', 'pages/web/preview-image/index', 'pages/web/copy-text/index', 'pages/share/index'])
  assert.equal(fs.existsSync(path.join(built.work, 'actions')), false)
  const host = [{ route: 'pages/share/index' }, { route: 'pages/web/preview-image/index' }]
  const image = 'https://cdn.example.com/brief.png?X-Signature=abc'
  let run = actionRuntime(built.work, 'pages/web/preview-image/index', host)
  run.page.onLoad({ url: encodeURIComponent(image) })
  assert.deepEqual([...run.calls[0][1].urls], [image])
  assert.equal(run.calls[0][1].showmenu, true)
  run.page.onShow(); run.page.onShow()
  assert.deepEqual(run.calls.at(-1), ['navigateBack', 1])
  // Opened from a card, a code or with a hostile URL: nothing runs.
  for (const [stack, url] of [[[{ route: 'pages/web/preview-image/index' }], image], [[{ route: 'pages/other/index' }, {}], image], [host, 'http://cdn.example.com/x.png'], [host, 'https://user:pw@cdn.example.com/x.png'], [host, 'javascript:alert(1)'], [host, undefined]]) {
    run = actionRuntime(built.work, 'pages/web/preview-image/index', stack)
    run.page.onLoad({ url: url === undefined ? undefined : encodeURIComponent(url) })
    assert.equal(run.page.data.failed, true, JSON.stringify([stack, url]))
    assert.equal(run.calls.length, 0)
  }
  run = actionRuntime(built.work, 'pages/web/preview-image/index', host)
  run.page.onLoad({ url: encodeURIComponent('https://cdn.example.com/fail.png') })
  assert.equal(run.page.data.failed, true)
  run = actionRuntime(built.work, 'pages/web/copy-text/index', [{ route: 'pages/web/index' }, {}])
  run.page.onLoad({ text: encodeURIComponent('https://example.com/download') })
  assert.deepEqual(run.calls, [['setClipboardData', 'https://example.com/download'], ['navigateBack', 1]])
  for (const [stack, text] of [[[{}], 'x'], [[{ route: 'pages/web/index' }, {}], ''], [[{ route: 'pages/web/index' }, {}], 'x'.repeat(2049)], [[{ route: 'pages/web/index' }, {}], 'a\u0000b']]) {
    run = actionRuntime(built.work, 'pages/web/copy-text/index', stack)
    run.page.onLoad({ text: encodeURIComponent(text) })
    assert.equal(run.page.data.failed, true)
    assert.equal(run.calls.length, 0)
  }
  run = actionRuntime(built.work, 'pages/web/copy-text/index', [{ route: 'pages/web/index' }, {}])
  run.page.onLoad({ text: 'fail' })
  assert.equal(run.page.data.failed, true)
  for (const actions of [['unknown'], ['copyText', 'copyText'], 'copyText', null]) {
    config.miniprogram.actions = actions
    assert.throws(() => prebuildMiniprogram(config, env), /miniprogram\.actions/)
  }
  assert.equal(decodeMiniProgramQuery('%E0%A4%A'), null)
})

test('Moments card page: no web-view, composes from a host page, renders statically in single-page mode, else redirects', t => {
  const { config, env, root } = routedFixture(t)
  fs.writeFileSync(path.join(root, 'cover.png'), 'png-bytes')
  git(root, 'add', '.'); git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'cover')
  config.miniprogram.share = { image: 'cover.png' }
  config.miniprogram.actions = ['shareTimeline']
  const built = prebuildMiniprogram(config, env)
  const page = 'pages/web/share-timeline/index'
  assert.ok(readJson(path.join(built.dir, 'app.json')).pages.includes(page))
  assert.doesNotMatch(fs.readFileSync(path.join(built.dir, page + '.wxml'), 'utf8'), /web-view/)
  const card = { title: encodeURIComponent('  周会纪要  '), path: encodeURIComponent(`/share/${TOKEN}`) }
  // From the web-view: the site comes from the host page below, never from the query.
  const host = [{ route: 'pages/share/index', site: 'prod' }, { route: page }]
  let run = actionRuntime(built.work, page, host)
  run.page.onLoad({ ...card, site: 'test', image: encodeURIComponent('https://prod.example.com/og.png') })
  assert.equal(run.page.data.mode, 'compose')
  assert.deepEqual(run.calls.find(call => call[0] === 'showShareMenu'), ['showShareMenu', ['shareAppMessage', 'shareTimeline']])
  const timeline = run.page.onShareTimeline()
  assert.equal(timeline.title, '周会纪要')
  assert.equal(timeline.imageUrl, 'https://prod.example.com/og.png')
  assert.equal(timeline.query, `title=${encodeURIComponent('周会纪要')}&path=${encodeURIComponent(`/share/${TOKEN}`)}&site=prod&image=${encodeURIComponent('https://prod.example.com/og.png')}`)
  assert.deepEqual({ ...run.page.onShareAppMessage() }, { title: '周会纪要', path: `/pages/web/index?path=${encodeURIComponent(`/share/${TOKEN}`)}&site=prod`, imageUrl: 'https://prod.example.com/og.png' })
  // Opened from Moments (single-page mode): the static card only — no redirect, no share menu.
  const reopen = Object.fromEntries(timeline.query.split('&').map(pair => pair.split('=')))
  run = actionRuntime(built.work, page, [{ route: page }], 1154)
  run.page.onLoad(reopen)
  assert.equal(run.page.data.mode, 'single')
  assert.equal(run.page.data.card.site, 'prod')
  assert.deepEqual(run.calls, [])
  // "前往小程序" (normal mode, nothing below): straight into the routed web-view page.
  run = actionRuntime(built.work, page, [{ route: page }], 1155)
  run.page.onLoad(reopen)
  assert.deepEqual(run.calls, [['redirectTo', `/pages/web/index?path=${encodeURIComponent(`/share/${TOKEN}`)}&site=prod`]])
  assert.equal(run.page.data.mode, 'single')
  // Foreign image origin falls back to the configured share image (not repeated in the query).
  run = actionRuntime(built.work, page, [{ route: 'pages/web/index', site: 'test' }, { route: page }])
  run.page.onLoad({ ...card, image: encodeURIComponent('https://evil.example/x.png') })
  assert.equal(run.page.data.card.imageUrl, '/env/share-image.jpg'.replace('.jpg', '.png'))
  assert.doesNotMatch(run.page.onShareTimeline().query, /image=/)
  assert.equal(run.page.onShareAppMessage().path, `/pages/web/index?path=${encodeURIComponent(`/share/${TOKEN}`)}`)
  // Invalid inputs never produce a card.
  for (const [stack, query, scene] of [
    [host, { ...card, title: encodeURIComponent('x'.repeat(65)) }],
    [host, { ...card, title: encodeURIComponent('  ') }],
    [host, { ...card, title: encodeURIComponent('a\nb') }],
    [host, { ...card, path: encodeURIComponent('//evil.example/x') }],
    [host, { ...card, path: encodeURIComponent('/a/../b') }],
    [host, { title: card.title }],
    [[{ route: 'pages/share/index', site: 'unused' }, { route: page }], card],
    [[{ route: page }], { ...card, site: 'unused' }, 1154],
    [[{ route: page }], card, 1154],
  ]) {
    run = actionRuntime(built.work, page, stack, scene)
    run.page.onLoad(query)
    assert.equal(run.page.data.mode, 'invalid', JSON.stringify(query))
    assert.equal(run.calls.length, 0)
    assert.equal(run.page.onShareAppMessage().path, '/pages/web/index')
  }
  // A failed redirect still leaves the static card visible.
  run = actionRuntime(built.work, page, [{ route: page }], 1001)
  run.page.onLoad({ ...reopen, path: encodeURIComponent('/share/fail') })
  assert.equal(run.page.data.mode, 'single')
  assert.equal(miniProgramTimelineCard({ sites: {} }, 'test', card), null)
})
