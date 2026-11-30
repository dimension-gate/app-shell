import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import { nshTarget, identity, packageArgs } from '../src/nsh.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const example = () => JSON.parse(fs.readFileSync(path.join(root, 'examples/nsh-hello/appshell.config.json'), 'utf8'))

test('nsh 配置：示例通过；engine 缺失或未知直接报错', () => {
  const config = parseConfig(example(), '/repo')
  assert.equal(config.engine, 'nsh')
  assert.deepEqual(environment(config, 'test').values, { apiOrigin: 'https://test-api.example.com', debug: true })
  const noEngine = example(); delete noEngine.engine
  assert.throws(() => parseConfig(noEngine, '/repo'), /engine: 必须是 webview \/ nsh/)
  const webviewField = example(); webviewField.web = {}
  assert.throws(() => parseConfig(webviewField, '/repo'), /web: 未知字段/)
})

test('nsh 配置：版本必须锁定，签名成对出现，值只能是标量', () => {
  const floating = example(); floating.nsh.version = 'latest'
  assert.throws(() => parseConfig(floating, '/repo'), /锁定的 nsh 版本/)
  const half = example(); half.android.signing.keystore = 'release.jks'
  assert.throws(() => parseConfig(half, '/repo'), /要么都填/)
  const nested = example(); nested.environments.test.values.obj = { a: 1 }
  assert.throws(() => parseConfig(nested, '/repo'), /只能是字符串、数字或布尔/)
})

test('nsh 目标与包名按平台分派', () => {
  const config = parseConfig(example(), '/repo')
  assert.equal(nshTarget('ios', { simulator: true }), 'ios-simulator')
  assert.equal(nshTarget('desktop', { os: 'darwin' }), 'macos')
  assert.equal(nshTarget('desktop', { os: 'win32' }), 'windows')
  assert.throws(() => nshTarget('desktop', { os: 'aix' }), /只能是/)
  assert.deepEqual(identity(config, 'android'), { id: 'com.example.hello', build: 1 })
})

test('nsh package 参数：debug 不签名；release 缺签名或密码直接报错', () => {
  const config = parseConfig(example(), '/repo')
  const debug = packageArgs(config, 'android', 'android', { type: 'debug', out: '/o' })
  assert.deepEqual(debug.slice(0, 4), ['package', 'App.tsx', '--target', 'android'])
  assert.ok(!debug.includes('--keystore'))
  assert.throws(() => packageArgs(config, 'android', 'android', { type: 'release', out: '/o' }), /android\.signing/)
  const signed = example(); signed.android.signing = { keystore: 'keys/release.jks', keyAlias: 'upload' }
  const cfg = parseConfig(signed, '/repo')
  delete process.env.NSH_KEYSTORE_PASSWORD
  assert.throws(() => packageArgs(cfg, 'android', 'android', { type: 'release', out: '/o' }), /NSH_KEYSTORE_PASSWORD/)
  process.env.NSH_KEYSTORE_PASSWORD = 'x'
  const args = packageArgs(cfg, 'android', 'android', { type: 'release', out: '/o' })
  assert.equal(args[args.indexOf('--keystore') + 1], '/repo/keys/release.jks')
  delete process.env.NSH_KEYSTORE_PASSWORD
  // nsh 0.4.0 的 package 没有 --arch：只出本机架构
  assert.ok(!packageArgs(config, 'desktop', 'macos', { type: 'release', out: '/o' }).includes('--arch'))
})

test('nsh 0.4.0 没有 OTA：ota 必须是 null', () => {
  const withOta = example(); withOta.ota = { releaseKey: 'k', releaseCert: 'c', updateKey: 'u' }
  assert.throws(() => parseConfig(withOta, '/repo'), /还没有 OTA/)
})
