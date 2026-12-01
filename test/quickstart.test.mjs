import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { loadConfig, parseConfig, webVersion } from '../src/config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const quickstart = path.join(root, 'examples/quickstart')
const rawConfig = () => JSON.parse(fs.readFileSync(path.join(quickstart, 'appshell.config.json'), 'utf8'))

test('Quickstart 通过严格 v1 WebView 校验', () => {
  const config = loadConfig(quickstart)
  assert.equal(config.root, quickstart)
  assert.equal(config.engine, 'webview')
  assert.equal(config.app.name, 'Quickstart')
  assert.equal(config.android.applicationId, 'com.example.quickstart')
  assert.equal(config.ios.bundleId, 'com.example.quickstart')
  assert.deepEqual(config.capabilities, [])
  assert.deepEqual(config.permissions, [])
  assert.equal(config.desktop, null)
  assert.deepEqual(Object.keys(config.environments), ['test'])
})

test('Quickstart 资源满足生成器的检查', async () => {
  const { checkResources } = await import('../src/android.mjs')
  assert.doesNotThrow(() => checkResources(path.join(quickstart, 'resources/android'), []))

  const ios = path.join(quickstart, 'resources/ios')
  assert.deepEqual(fs.readdirSync(ios), ['AppIcon.appiconset'])
  const contents = JSON.parse(fs.readFileSync(path.join(ios, 'AppIcon.appiconset/Contents.json'), 'utf8'))
  assert.ok(contents.images.length > 0)
  for (const image of contents.images) {
    assert.equal(fs.existsSync(path.join(ios, 'AppIcon.appiconset', image.filename)), true, image.filename)
  }
})

test('Quickstart 不发布、不热更，版本不依赖环境变量', () => {
  const config = parseConfig(rawConfig(), quickstart)
  assert.equal('release' in config, false)
  assert.equal(config.capabilities.includes('hotUpdate'), false)
  assert.equal(config.android.hotUpdate, null)
  assert.equal(config.ios.hotUpdate, null)
  assert.deepEqual(config.web.version, { packageJson: 'package.json' })
  assert.equal('env' in config.web.version, false)
  assert.deepEqual(config.environments.test.buildEnv, {})

  // 版本来自 package.json：同名环境变量存在时也不会改变结果。
  const packageVersion = JSON.parse(fs.readFileSync(path.join(quickstart, 'package.json'), 'utf8')).version
  const previous = process.env.APPSHELL_WEB_VERSION
  process.env.APPSHELL_WEB_VERSION = '9.9.9'
  try {
    assert.equal(webVersion(config), packageVersion)
  } finally {
    if (previous === undefined) delete process.env.APPSHELL_WEB_VERSION
    else process.env.APPSHELL_WEB_VERSION = previous
  }
})

test('Quickstart 在临时目录跑零依赖 Web build，产出干净的 dist/index.html', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-quickstart-'))
  try {
    fs.cpSync(quickstart, temp, { recursive: true })
    // 预置一个旧文件，确认 build 会先清空 dist/。
    fs.rmSync(path.join(temp, 'dist'), { recursive: true, force: true })
    fs.mkdirSync(path.join(temp, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(temp, 'dist', 'stale.txt'), 'stale')

    const config = loadConfig(temp)
    assert.deepEqual(config.web.command, ['npm', 'run', 'build'])
    const result = spawnSync(process.execPath, ['build.mjs'], { cwd: temp, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr || result.stdout)

    const output = path.join(temp, config.web.outDir, 'index.html')
    assert.equal(fs.existsSync(output), true)
    assert.match(fs.readFileSync(output, 'utf8'), /Dimension Gate Quickstart/)
    assert.equal(fs.existsSync(path.join(temp, config.web.outDir, 'stale.txt')), false)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
