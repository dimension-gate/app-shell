import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'

const bin = fileURLToPath(new URL('../bin/appshell.mjs', import.meta.url))
const example = () => JSON.parse(fs.readFileSync(new URL('../examples/demo/appshell.config.json', import.meta.url), 'utf8'))
function fixture(t, engine = 'webview') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-cli-miniprogram-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const raw = engine === 'webview' ? example() : JSON.parse(fs.readFileSync(new URL('../examples/nsh-hello/appshell.config.json', import.meta.url), 'utf8'))
  fs.writeFileSync(path.join(root, 'appshell.config.json'), JSON.stringify(raw))
  fs.writeFileSync(path.join(root, '.gitignore'), '/.appshell/\n')
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']]) {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }
  return root
}
function cli(root, ...args) {
  const env = { ...process.env }
  delete env.APPSHELL_WX_MP_KEY_PATH
  return spawnSync(process.execPath, [bin, ...args], { cwd: root, env, encoding: 'utf8' })
}

test('CLI miniprogram：无 --type / Web 版本 / 密钥生成工程与归档', t => {
  const root = fixture(t)
  for (const command of ['prebuild', 'build']) {
    const result = cli(root, command, 'miniprogram', '--env', 'test')
    assert.equal(result.status, 0, result.stderr)
  }
  const project = JSON.parse(fs.readFileSync(path.join(root, '.appshell/miniprogram/project.config.json'), 'utf8'))
  assert.equal(project.appid, 'wx0123456789abcdef')
  assert.ok(fs.existsSync(path.join(root, '.appshell/out/Demo-miniprogram-0.1.0-test.zip.sha256')))
})

test('CLI miniprogram：dry-run 数字 robot 被解析，既无密钥也不上传', t => {
  const root = fixture(t)
  const result = cli(root, 'publish', 'miniprogram', '--env', 'test', '--kind', 'app', '--robot', '30', '--notes', '本地验证', '--dry-run')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /dry-run/)
  assert.match(result.stderr, /未上传/)
})

test('CLI miniprogram：不兼容选项与 webbundle 明确拒绝，不误入原生构建', t => {
  const root = fixture(t)
  const cases = [
    [['build', '--type', 'release'], /不使用 --type/],
    [['build', '--os', 'darwin'], /不支持 --os/],
    [['build', '--simulator'], /不支持 --simulator/],
    [['webbundle'], /不支持 webbundle/],
    [['publish', '--kind', 'webbundle'], /--kind 只能是 app/],
    [['build', '--robot', '1'], /--robot 只用于/],
    [['publish', '--kind', 'app', '--robot', '0'], /--robot 必须/],
    [['publish', '--kind', 'app', '--robot', '1.5'], /--robot 必须/],
    [['publish', '--kind', 'app', '--robot', '31'], /--robot 必须/],
    [['publish', '--kind', 'app', '--robot', '1', '--dry-run'], /notes/],
    [['publish', '--kind', 'app', '--notes', 'test', '--dry-run'], /robot/],
    [['publish', '--kind', 'app', '--robot', '1', '--notes', 'test'], /APPSHELL_WX_MP_KEY_PATH/],
  ]
  for (const [[command, ...options], expected] of cases) {
    const result = cli(root, command, 'miniprogram', '--env', 'test', ...options)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, expected)
  }
  assert.equal(fs.existsSync(path.join(root, '.appshell')), false)
})

test('CLI：nsh 不接受 miniprogram', t => {
  const root = fixture(t, 'nsh')
  const result = cli(root, 'build', 'miniprogram', '--env', 'test')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /只支持 webview|需要平台参数/)
})
