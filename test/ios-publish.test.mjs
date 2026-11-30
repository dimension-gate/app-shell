import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, environment } from '../src/config.mjs'
import { publish } from '../src/publish.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const raw = JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
delete raw.release
for (const env of Object.values(raw.environments)) delete env.artifactEnvironment
const config = parseConfig(raw, root)
const env = environment(config, 'test')

/** 发布分流只在本机：注入本地 stub，绝不连接 Apple / 微信。 */
function stubs({ key = { keyId: 'KEY', issuerId: 'ISSUER', keyPath: '/tmp/key.p8' } } = {}) {
  const calls = { build: 0, upload: 0 }
  const options = {
    buildIos: () => { calls.build += 1; return { file: '/tmp/Demo.ipa' } },
    uploadTestFlight: async () => { calls.upload += 1; return { status: 'uploaded' } },
    ascKeyFromEnv: () => key,
  }
  return { calls, options }
}

test('iOS 发布：dry-run 只在本地构建，不上传', async () => {
  const stub = stubs()
  const result = await publish(config, env, { platform: 'ios', kind: 'app', dryRun: true }, stub.options)
  assert.equal(stub.calls.build, 1)
  assert.equal(stub.calls.upload, 0)
  assert.equal(result.upload.status, 'skipped')
  assert.equal(result.upload.service, 'appStoreConnect')
  assert.equal(result.artifact.file, '/tmp/Demo.ipa')
})

test('iOS 发布：缺密钥在构建前失败', async () => {
  const stub = stubs({ key: null })
  await assert.rejects(publish(config, env, { platform: 'ios', kind: 'app' }, stub.options), /App Store Connect API 密钥/)
  assert.equal(stub.calls.build, 0)
  assert.equal(stub.calls.upload, 0)
})

test('iOS 发布：真实上传走注入的 TestFlight，传入本机密钥', async () => {
  const stub = stubs()
  const key = { keyId: 'KEY', issuerId: 'ISSUER', keyPath: '/tmp/key.p8' }
  stub.options.ascKeyFromEnv = () => key
  const seen = []
  stub.options.uploadTestFlight = async (...args) => { stub.calls.upload += 1; seen.push(args); return { status: 'uploaded' } }
  const result = await publish(config, env, { platform: 'ios', kind: 'app' }, stub.options)
  assert.equal(stub.calls.build, 1)
  assert.equal(stub.calls.upload, 1)
  assert.deepEqual(seen, [['/tmp/Demo.ipa', key]])
  assert.equal(result.upload.status, 'completed')
  assert.equal(result.upload.service, 'appStoreConnect')
})

test('iOS 热更新包在构建前拒绝：不是官方上传目标', async () => {
  const stub = stubs()
  await assert.rejects(publish(config, env, { platform: 'ios', kind: 'webbundle' }, stub.options), /app|本地|不支持|只支持|只能/)
  assert.equal(stub.calls.build, 0)
  assert.equal(stub.calls.upload, 0)
})
