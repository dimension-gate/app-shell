import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'

import { digestDirectory } from '../src/web.mjs'
import { sha256File } from '../src/util.mjs'

const bin = fileURLToPath(new URL('../bin/appshell.mjs', import.meta.url))
const fixtureConfig = fileURLToPath(new URL('./fixtures/local-package/appshell.config.json', import.meta.url))

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-local-pack-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const raw = JSON.parse(fs.readFileSync(fixtureConfig, 'utf8'))
  raw.web.command = [process.execPath, 'build-web.mjs', 'dist-shell']
  raw.desktop.web.command = [process.execPath, 'build-web.mjs', 'dist-desktop']
  fs.writeFileSync(path.join(dir, 'appshell.config.json'), JSON.stringify(raw))
  fs.writeFileSync(path.join(dir, 'build-web.mjs'), [
    "import fs from 'node:fs'",
    'const out = process.argv[2]',
    'fs.rmSync(out, { recursive: true, force: true })',
    'fs.mkdirSync(`${out}/assets`, { recursive: true })',
    "fs.writeFileSync(`${out}/index.html`, '<!doctype html><title>Demo</title>')",
    "fs.writeFileSync(`${out}/assets/app.js`, 'console.log(1)')",
  ].join('\n'))
  fs.writeFileSync(path.join(dir, '.gitignore'), '/.appshell/\n/dist-shell/\n/dist-desktop/\n')
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']]) {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  return dir
}

function cli(dir, ...args) {
  return spawnSync(process.execPath, [bin, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, APPSHELL_WEB_VERSION: '1.2.3' },
  })
}

function outputs(dir) {
  return fs.readdirSync(path.join(dir, '.appshell/out')).sort()
}

function assertSha(file) {
  const sidecar = `${file}.sha256`
  assert.ok(fs.existsSync(sidecar), sidecar)
  const [hash, name] = fs.readFileSync(sidecar, 'utf8').trim().split(/\s+/)
  assert.equal(hash, sha256File(file))
  assert.equal(name, path.basename(file))
}

test('本地 Android 热更新包：ZIP + SHA-256 + 包内清单与 Web 版本', t => {
  const dir = fixture(t)
  const result = cli(dir, 'webbundle', 'android', '--env', 'test')
  assert.equal(result.status, 0, result.stderr)
  const files = outputs(dir)
  const zip = files.find(name => name.endsWith('.zip'))
  assert.ok(zip, files.join('\n'))
  const file = path.join(dir, '.appshell/out', zip)
  assertSha(file)
  const entries = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' })
  assert.match(entries, /appshell-build\.json/)
  const manifest = JSON.parse(execFileSync('unzip', ['-p', file, 'appshell-build.json'], { encoding: 'utf8' }))
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.platform, 'android')
  assert.equal(manifest.environment, 'test')
  assert.equal(manifest.appId, 'com.example.demo')
  assert.equal(manifest.webVersion, '1.2.3')
  assert.equal(manifest.sourceDirty, false)
  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-local-zip-'))
  t.after(() => fs.rmSync(extracted, { recursive: true, force: true }))
  execFileSync('unzip', ['-q', file, '-d', extracted])
  assert.equal(manifest.bundleSha256, digestDirectory(extracted))
})

test('本地桌面热更新包：ustar tar.gz + SHA-256 + 包内清单与 Web 版本', t => {
  const dir = fixture(t)
  const result = cli(dir, 'webbundle', 'desktop', '--env', 'test')
  assert.equal(result.status, 0, result.stderr)
  const files = outputs(dir)
  const archive = files.find(name => name.endsWith('.tar.gz'))
  assert.ok(archive, files.join('\n'))
  const file = path.join(dir, '.appshell/out', archive)
  assertSha(file)
  const tar = zlib.gunzipSync(fs.readFileSync(file))
  assert.equal(tar.subarray(257, 262).toString('latin1'), 'ustar')
  const entries = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' })
  assert.match(entries, /(^|\/)appshell-build\.json$/m)
  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-local-tar-'))
  t.after(() => fs.rmSync(extracted, { recursive: true, force: true }))
  execFileSync('tar', ['-xzf', file, '-C', extracted])
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'appshell-build.json'), 'utf8'))
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.platform, 'desktop')
  assert.equal(manifest.environment, 'test')
  assert.equal(manifest.appId, 'com.example.demo')
  assert.equal(manifest.webVersion, '1.2.3')
  assert.equal(manifest.sourceDirty, false)
  assert.equal(manifest.bundleSha256, digestDirectory(extracted))
})
