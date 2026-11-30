import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseConfig, environment, PLATFORMS, NSH_PLATFORMS, ENGINES } from '../src/config.mjs'

const example = () => JSON.parse(fs.readFileSync(new URL('../examples/demo/appshell.config.json', import.meta.url), 'utf8'))
const multiExample = () => JSON.parse(fs.readFileSync(new URL('./fixtures/demo-multi-env/appshell.config.json', import.meta.url), 'utf8'))

test('小程序配置：独立版本/环境，仍然只有两个引擎', () => {
  const raw = multiExample()
  const config = parseConfig(raw, '/repo')
  assert.deepEqual(ENGINES, ['webview', 'nsh'])
  assert.ok(PLATFORMS.includes('miniprogram'))
  assert.ok(!NSH_PLATFORMS.includes('miniprogram'))
  assert.equal(config.miniprogram.appId, 'wx0123456789abcdef')
  assert.equal(config.miniprogram.version, '0.1.0')
  assert.equal(environment(config, 'prod').miniprogram.siteOrigin, 'https://example.com')
  raw.environments.test.miniprogram.apiOrigin = null
  assert.doesNotThrow(() => parseConfig(raw, '/repo'))
  raw.miniprogram.extension = { command: ['node', 'scripts/export.ts'], dir: '.appshell/native-extension' }
  assert.doesNotThrow(() => parseConfig(raw, '/repo'))
})

test('小程序配置：可省略的 opt-in；启用后每个环境必填，null 联动与未知字段不回退', () => {
  // Omitted entirely (configs written before 0.17.0): valid and disabled.
  let raw = example(); delete raw.miniprogram
  for (const env of Object.values(raw.environments)) delete env.miniprogram
  assert.equal(parseConfig(raw, '/repo').miniprogram, null)
  // Explicit nulls (0.17.0/0.17.1 configs) stay valid.
  raw = example(); raw.miniprogram = null
  for (const env of Object.values(raw.environments)) env.miniprogram = null
  assert.equal(parseConfig(raw, '/repo').miniprogram, null)
  // Disabled but an environment still configures it: rejected, not silently ignored.
  raw = example(); delete raw.miniprogram
  assert.throws(() => parseConfig(raw, '/repo'), /没有启用 miniprogram 时省略或写 null/)
  raw = example(); raw.miniprogram = null
  assert.throws(() => parseConfig(raw, '/repo'), /没有启用 miniprogram 时省略或写 null/)
  // Enabled: every environment must declare its origins.
  raw = example(); delete raw.environments.test.miniprogram
  assert.throws(() => parseConfig(raw, '/repo'), /environments.test.miniprogram: 必须是对象/)
  raw = example(); raw.environments.test.miniprogram = null
  assert.throws(() => parseConfig(raw, '/repo'), /environments.test.miniprogram: 必须是对象/)
  raw = example(); raw.miniprogram.secret = 'forbidden'
  assert.throws(() => parseConfig(raw, '/repo'), /secret: 未知字段/)
  raw = multiExample(); raw.environments.prod.miniprogram.fallback = 'test'
  assert.throws(() => parseConfig(raw, '/repo'), /fallback: 未知字段/)
})

test('小程序配置：拒绝错误标识/版本、域名、外部入口与扩展目录穿越', () => {
  for (const [field, value] of [['appId', 'invalid'], ['version', 'latest'], ['libVersion', 'latest'], ['entryPath', '//evil.test'], ['entryPath', '/%252e%252e/login'], ['entryPath', '/%255c%255cevil.test']]) {
    const raw = example(); raw.miniprogram[field] = value
    assert.throws(() => parseConfig(raw, '/repo'), new RegExp(`miniprogram\\.${field}`))
  }
  for (const origin of ['http://example.test', 'https://example.test/path', 'https://user@example.test', 'https://example.test:99999', 'https://-example.test']) {
    const raw = example(); raw.environments.test.miniprogram.siteOrigin = origin
    assert.throws(() => parseConfig(raw, '/repo'), /siteOrigin/)
  }
  for (const dir of ['../secrets', '/tmp/ext', '.']) {
    const raw = example(); raw.miniprogram.extension = { command: ['node'], dir }
    assert.throws(() => parseConfig(raw, '/repo'), /extension.dir/)
  }
})

test('小程序配置：routes / share / sitemap 必须显式写出，按环境名与页面规则严格校验', () => {
  for (const key of ['routes', 'share', 'sitemap', 'actions']) {
    const raw = example(); delete raw.miniprogram[key]
    assert.throws(() => parseConfig(raw, '/repo'), new RegExp(`miniprogram\\.${key}: 缺失`))
  }
  let raw = example()
  raw.miniprogram.routes = []; raw.miniprogram.share = null; raw.miniprogram.sitemap = null; raw.miniprogram.actions = []
  assert.doesNotThrow(() => parseConfig(raw, '/repo'))
  raw = multiExample()
  raw.miniprogram.routes.push({ page: 'pages/scan-test/index', environment: 'test', targets: [{ params: { scene: '^[A-Za-z0-9]{32}$' }, path: '/share/{scene}' }] })
  raw.miniprogram.routes.push({ page: 'pages/recents/index', environment: { param: 'env', values: { production: 'prod', preview: 'pre' } }, targets: [{ params: {}, path: '/share/recent' }] })
  raw.miniprogram.share = { image: 'appshell/miniprogram/share-cover.jpg' }
  const config = parseConfig(raw, '/repo')
  assert.equal(config.miniprogram.routes.length, 4)
  for (const [mutate, error] of [
    [r => { r.miniprogram.routes[2].environment = 'staging' }, /routes\[2\]\.environment: 必须是已配置的环境名/],
    [r => { r.miniprogram.routes[3].environment.values.production = 'production' }, /environment\.values\.production/],
    [r => { r.miniprogram.routes[0].targets[0].path = '//evil.test/{token}' }, /routes\[0\]\.targets\[0\]\.path/],
    [r => { r.miniprogram.share = { image: '../cover.jpg' } }, /share\.image/],
    [r => { r.miniprogram.share = { image: 'cover.webp' } }, /share\.image/],
    [r => { r.miniprogram.share = {} }, /share\.image: 必须显式配置/],
    [r => { r.miniprogram.sitemap = { rules: [] } }, /sitemap\.rules/],
    [r => { r.miniprogram.sitemap.rules[0].matching = 'inclusive' }, /matching 需要同时声明 params/],
    [r => { r.miniprogram.sitemap.rules[0].action = 'block' }, /action/],
    [r => { delete r.miniprogram.sitemap.rules[0].priority }, /priority: 必须显式配置/],
    [r => { r.miniprogram.actions = ['saveFile'] }, /miniprogram\.actions: 未知动作/],
  ]) {
    const invalid = structuredClone(raw); mutate(invalid)
    assert.throws(() => parseConfig(invalid, '/repo'), error)
  }
})

test('小程序配置：页面不能占用通用壳自己写的 app / sitemap 等路径', () => {
  for (const page of ['app', 'APP', 'sitemap', 'pages/web/index', 'env/config', 'lib/web-host']) {
    const raw = example()
    raw.miniprogram.routes.push({ page, environment: 'test', targets: [{ params: {}, path: '/share/recent' }] })
    assert.throws(() => parseConfig(raw, '/repo'), /保留给通用壳/)
  }
  const raw = example()
  raw.miniprogram.routes.push({ page: 'pages/foo/index', environment: 'test', targets: [{ params: {}, path: '/share/recent' }] })
  assert.doesNotThrow(() => parseConfig(raw, '/repo'))
})
