import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'

const bin = fileURLToPath(new URL('../bin/appshell.mjs', import.meta.url))
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function demoConfig() {
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))
  delete raw.release
  for (const env of Object.values(raw.environments)) delete env.artifactEnvironment
  return raw
}

function nshConfig() {
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'examples/nsh-hello/appshell.config.json'), 'utf8'))
  delete raw.release
  for (const env of Object.values(raw.environments)) delete env.artifactEnvironment
  return raw
}

function fixture(t, config = demoConfig()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-cli-public-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'appshell.config.json'), JSON.stringify(config))
  fs.writeFileSync(path.join(dir, '.gitignore'), '/.appshell/\n')
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']]) {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  return dir
}

function cli(cwd, ...args) {
  const env = { ...process.env }
  delete env.APPSHELL_WX_MP_KEY_PATH
  delete env.APPSHELL_WEB_VERSION
  return spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' })
}

test('config：两种引擎都只打印白名单摘要，不回显 buildEnv、签名或内部来源', t => {
  const raw = demoConfig()
  raw.environments.test.buildEnv.DEMO_SENTINEL = 'BUILDENV-SENTINEL-VALUE'
  raw.desktop.installReceipt = null
  const dir = fixture(t, raw)
  const result = cli(dir, 'config', '--env', 'test')
  assert.equal(result.status, 0, result.stderr)
  const output = result.stdout + result.stderr
  assert.match(output, /schemaVersion/)
  assert.match(output, /webview/)
  assert.match(output, /Demo/)
  assert.match(output, /test/)
  assert.doesNotMatch(output, /BUILDENV-SENTINEL-VALUE/)
  assert.doesNotMatch(output, /buildEnv/)
  assert.doesNotMatch(output, /signing/i)
  assert.doesNotMatch(output, /apollo|artifact|platformctl|configSource/i)
})

test('config：非法 JSON 只报错误，不回显原文', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-cli-json-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'appshell.config.json'), '{"schemaVersion":1,"app":{"name":"JSON-SENTINEL')
  const result = cli(dir, 'config', '--env', 'test')
  assert.equal(result.status, 1)
  assert.doesNotMatch(result.stdout + result.stderr, /JSON-SENTINEL/)
})

test('内部命令与旧参数一律拒绝，且不生成构建产物', t => {
  const dir = fixture(t)
  const cases = [
    ['--runtime-path'],
    ['--platform-preflight'],
    ['apollo', 'verify', '--env', 'test'],
    ['lock', '--env', 'test', '--out', 'lock.json'],
    ['credentials', 'pack', '--type', 'android', '--input', 'x', '--out', 'y'],
    ['publish-file', '--service', 'https://example.com', '--project', 'demo', '--version', '1.0.0', '--environment', 'test', '--file', 'x', '--platform', 'android', '--architecture', 'universal', '--format', 'apk'],
    ['config', '--env', 'test', '--lock', 'lock.json'],
    ['config', '--env', 'test', '--target', 'android'],
    ['config', '--env', 'test', '--override-plan'],
    ['config', '--env', 'test', '--token-env', 'TOKEN'],
    ['config', '--env', 'test', '--candidate'],
    ['config', '--env', 'test', '--service', 'https://example.com'],
    ['config', '--env', 'test', '--input', 'x'],
    ['config', '--env', 'test', '--out', 'x'],
    ['build', 'android', '--env', 'test', '--bootstrap-stdin'],
  ]
  for (const args of cases) {
    const result = cli(dir, ...args)
    assert.equal(result.status, 1, `${args.join(' ')}\n${result.stdout}${result.stderr}`)
  }
  assert.equal(fs.existsSync(path.join(dir, 'lock.json')), false)
  assert.equal(fs.existsSync(path.join(dir, '.appshell')), false)
})

test('不支持的发布目标在构建前失败，提示使用本地构建 / 打包', t => {
  const dir = fixture(t)
  const cases = [
    ['publish', 'android', '--env', 'test', '--kind', 'app'],
    ['publish', 'android', '--env', 'test', '--kind', 'webbundle'],
    ['publish', 'desktop', '--env', 'test', '--kind', 'app'],
    ['publish', 'harmony', '--env', 'test', '--kind', 'app'],
    ['publish', 'ios', '--env', 'test', '--kind', 'webbundle'],
    ['publish', 'miniprogram', '--env', 'test', '--kind', 'webbundle'],
  ]
  for (const args of cases) {
    const result = cli(dir, ...args)
    assert.equal(result.status, 1, `${args.join(' ')}\n${result.stdout}${result.stderr}`)
    assert.match(result.stderr, /本地|不支持|只支持|只能|仅/)
  }
  assert.equal(fs.existsSync(path.join(dir, '.appshell')), false)
  const nsh = fixture(t, nshConfig())
  const result = cli(nsh, 'publish', 'web', '--env', 'test', '--kind', 'app')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /本地|不支持|只支持|只能|仅/)
  assert.equal(fs.existsSync(path.join(nsh, '.appshell')), false)
})

test('--help 只介绍公开命令，不包含内部接入', () => {
  const result = cli(root, '--help')
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stdout, /apollo|platformctl|publish-file|credentials pack|schemaVersion 2/i)
  assert.doesNotMatch(result.stdout, /--runtime-path|--platform-preflight|--bootstrap-stdin|--lock\b|--target\b|--override-plan|--candidate|--token-env/)
})
