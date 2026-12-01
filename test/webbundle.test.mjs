import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const wb = require('../templates/desktop/lib/webbundle.js')
const site = require('../templates/desktop/lib/site.js')
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const APP = { appId: 'ai.example.app', environment: 'test' }
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

/** 一个 web 产物目录：index.html + appshell-build.json。 */
function webDir(version, overrides = {}) {
  const dir = tmp('appshell-webdir-')
  fs.writeFileSync(path.join(dir, 'index.html'), `<html>${version}</html>`)
  fs.mkdirSync(path.join(dir, 'assets'))
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), `console.log(${JSON.stringify(version)})`)
  fs.writeFileSync(path.join(dir, wb.MANIFEST_FILE), JSON.stringify({
    appId: APP.appId, environment: APP.environment, webVersion: version, sourceDirty: false, ...overrides,
  }))
  return dir
}

/** 用系统 tar 打 ustar 包（与 appshell publish 同一条命令）。 */
function tarball(dir) {
  const file = path.join(tmp('appshell-tar-'), 'bundle.tar.gz')
  execFileSync('tar', ['--format', 'ustar', '-czf', file, '-C', dir, '.'])
  return fs.readFileSync(file)
}

/** 假的发布端：latest 返回给定版本，下载地址返回包与 .sha256。 */
function fakeRemote(version, archive) {
  const sha = createHash('sha256').update(archive).digest('hex')
  const url = `https://artifacts.test/${version}.tar.gz`
  return {
    fetchLatestImpl: async () => ({ version, url }),
    downloadImpl: async u => {
      if (u === url) return archive
      if (u === `${url}.sha256`) return Buffer.from(`${sha}  bundle.tar.gz\n`)
      throw new Error(`unexpected ${u}`)
    },
  }
}

const start = (bakedRoot, userDataDir, remote) => wb.startWebBundleUpdater({
  bakedRoot, userDataDir, ...APP, apiTarget: 'https://api.test', apiPath: '/api/v1', latestPath: '/latest',
  poll: false, log: () => {}, ...remote,
})

test('热更新：ustar 解包还原目录；含长名扩展或越界条目直接报错', async () => {
  const src = webDir('1.0.1')
  const out = tmp('appshell-extract-')
  await wb.extractTarGz(tarball(src), out)
  assert.equal(fs.readFileSync(path.join(out, 'assets', 'app.js'), 'utf8'), 'console.log("1.0.1")')
  assert.equal(wb.isNewerVersion('1.0.10', '1.0.9'), true)
  assert.equal(wb.isNewerVersion('1.0.9', '1.0.9'), false)
  assert.equal(wb.isNewerVersion('1.0.x', '1.0.1'), false)
  assert.deepEqual(wb.parseLatest(Buffer.from('{"version":"1.2.3","url":"https://x/y"}')), { version: '1.2.3', url: 'https://x/y' })
  assert.equal(wb.parseLatest(Buffer.from('{}')), null)
  assert.equal(wb.resolveBundleUrl('http://x/y', 'https://api.test'), null)
})

test('热更新：解压输出超过大小上限直接拒绝（解压炸弹）', async () => {
  const archive = tarball(webDir('1.0.1'))
  const out = tmp('appshell-extract-')
  await assert.rejects(wb.extractTarGz(archive, out, { maxExtractedBytes: 64 }), /解压后超过大小上限/)
})

test('热更新：发现新版 → 下载校验 → 待启用 → 启用切目录 → 确认后不再回退', async () => {
  const baked = webDir('1.0.0')
  const userData = tmp('appshell-ud-')
  const remote = fakeRemote('1.0.1', tarball(webDir('1.0.1')))
  const updater = await start(baked, userData, remote)
  assert.equal(updater.currentWebRoot(), baked)
  assert.equal(await updater.checkNow(), 'installed')
  assert.equal(updater.pending().version, '1.0.1')
  assert.equal(await updater.apply(), true)
  assert.match(fs.readFileSync(path.join(updater.currentWebRoot(), 'index.html'), 'utf8'), /1\.0\.1/)
  await updater.confirmReady()
  // 下次启动：已确认，继续用热更包
  const again = await start(baked, userData, remote)
  assert.match(again.currentWebRoot(), /1\.0\.1$/)
  assert.equal(await again.checkNow(), 'up-to-date')
})

test('热更新：别的应用、别的环境、未提交源码的包一律拒收', async () => {
  for (const bad of [{ appId: 'other.app' }, { environment: 'prod' }, { sourceDirty: true }]) {
    const updater = await start(webDir('1.0.0'), tmp('appshell-ud-'), fakeRemote('1.0.1', tarball(webDir('1.0.1', bad))))
    assert.equal(await updater.checkNow(), 'rejected')
    assert.equal(updater.pending(), null)
  }
  const tampered = fakeRemote('1.0.1', tarball(webDir('1.0.1')))
  const original = tampered.downloadImpl
  tampered.downloadImpl = async u => (u.endsWith('.sha256') ? original(u) : Buffer.concat([await original(u), Buffer.from('x')]))
  assert.equal(await (await start(webDir('1.0.0'), tmp('appshell-ud-'), tampered)).checkNow(), 'checksum-mismatch')
})

test('热更新：启用后连续两次冷启动没确认就回退内置产物；装了更新的安装包旧热更包作废', async () => {
  const baked = webDir('1.0.0')
  const userData = tmp('appshell-ud-')
  const remote = fakeRemote('1.0.1', tarball(webDir('1.0.1')))
  const first = await start(baked, userData, remote)
  await first.checkNow()
  await first.apply()
  const boot1 = await start(baked, userData, remote)
  assert.match(boot1.currentWebRoot(), /1\.0\.1$/, '第一次冷启动仍给机会')
  const boot2 = await start(baked, userData, remote)
  assert.equal(boot2.currentWebRoot(), baked, '第二次仍未确认 → 回退')

  const userData2 = tmp('appshell-ud-')
  const u = await start(baked, userData2, remote)
  await u.checkNow()
  await u.apply()
  await u.confirmReady()
  const newerInstaller = await start(webDir('1.0.2'), userData2, remote)
  assert.match(fs.readFileSync(path.join(newerInstaller.currentWebRoot(), 'index.html'), 'utf8'), /1\.0\.2/)
})

test('热更新端点挂在启动口令之后，路径与 Demo 页面约定一致', async () => {
  const baked = webDir('1.0.0')
  const userData = tmp('appshell-ud-')
  const updater = await start(baked, userData, fakeRemote('1.0.1', tarball(webDir('1.0.1'))))
  await updater.checkNow()
  const local = await site.startLocalSite({
    webRoot: () => updater.currentWebRoot(), apiPath: '/api/v1', apiTarget: 'https://127.0.0.1:1', userDataDir: userData,
    webBundles: { prefix: '/__demo', ...updater },
  })
  const call = (method, url, cookie) => new Promise(resolve => {
    const req = http.request(`${local.origin}${url}`, { method, headers: cookie ? { cookie } : {} }, res => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.end()
  })
  const cookie = `${site.NONCE_COOKIE}=${local.nonce}`
  try {
    assert.equal((await call('GET', '/__demo/web-bundle-status')).status, 403)
    assert.equal(JSON.parse((await call('GET', '/__demo/web-bundle-status', cookie)).body).pending.version, '1.0.1')
    assert.match((await call('GET', '/', cookie)).body, /1\.0\.0/)
    assert.equal((await call('POST', '/__demo/web-bundle-apply', cookie)).status, 200)
    assert.match((await call('GET', '/', cookie)).body, /1\.0\.1/, '启用后同一个站点立刻服务新目录')
    assert.equal((await call('POST', '/__demo/web-bundle-ready', cookie)).status, 204)
    assert.equal(JSON.parse((await call('GET', '/__demo/web-bundle-status', cookie)).body).pending, null)
  } finally {
    local.server.close()
  }
})

test('热更新 next-launch：后台下载好的包，下次冷启动自动切换，仍走两阶段确认', async () => {
  const baked = webDir('1.0.0')
  const userData = tmp('appshell-ud-')
  const remote = fakeRemote('1.0.1', tarball(webDir('1.0.1')))
  const auto = (opts = {}) => start(baked, userData, { ...remote, apply: 'next-launch', ...opts })
  const first = await auto()
  assert.equal(await first.checkNow(), 'installed')
  assert.equal(first.currentWebRoot(), baked, '本次会话不切，免得打断正在进行的操作')
  const second = await auto()
  assert.match(second.currentWebRoot(), /1\.0\.1$/, '下次冷启动自动切换')
  assert.equal(second.pending(), null)
  const third = await auto()
  assert.equal(third.currentWebRoot(), baked, '自动切换后仍要页面确认；两次冷启动未确认就回退')
  const fourth = await auto()
  assert.equal(fourth.currentWebRoot(), baked, '回退过的坏包不再自动启用（不会来回循环）')
  assert.equal(await fourth.checkNow(), 'known-bad', '也不再重新下载同一版本')
  const fixed = await start(baked, userData, { ...fakeRemote('1.0.2', tarball(webDir('1.0.2'))), apply: 'next-launch' })
  assert.equal(await fixed.checkNow(), 'installed', '修好后的新版本照常更新')
})

test('移动 OTA 桥只暴露 getInfo / notifyReady，页面不再能安装或激活热更新包', () => {
  const java = fs.readFileSync(path.join(repoRoot,
    'templates/android/capabilities/hotUpdate/main/java/cc/dimensiongate/appshell/WebBundleUpdaterPlugin.java'), 'utf8')
  const swift = fs.readFileSync(path.join(repoRoot,
    'templates/ios/swift/hotUpdate/WebBundleUpdaterPlugin.swift'), 'utf8')

  const javaMethods = [...java.matchAll(/@PluginMethod\s+public void (\w+)\(PluginCall/g)].map(m => m[1]).sort()
  assert.deepEqual(javaMethods, ['getInfo', 'notifyReady'], 'Android 公开面只剩 getInfo / notifyReady')
  const swiftMethods = [...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map(m => m[1]).sort()
  assert.deepEqual(swiftMethods, ['getInfo', 'notifyReady'], 'iOS 公开面只剩 getInfo / notifyReady')

  // 页面不能再安装 / 激活，也不能指定服务目录原地热切换
  for (const [platform, source] of [['Android', java], ['iOS', swift]]) {
    assert.doesNotMatch(source, /void\s+(install|activate)\s*\(\s*PluginCall/, `${platform} 不应暴露 install/activate`)
    assert.doesNotMatch(source, /func\s+(install|activate)\s*\(\s*_\s+call/, `${platform} 不应暴露 install/activate`)
    assert.doesNotMatch(source, /setServerBasePath/, `${platform} 不应保留页面触发的目录切换`)
  }

  // 原生 next-launch 自动更新与坏包回退机制保留
  assert.match(java, /AutoUpdate\.NEXT_LAUNCH\.equals\(AppShellConfig\.HOT_UPDATE_APPLY\)/)
  assert.match(java, /static void prepareBeforeBridge\(Context context\)/)
  assert.match(java, /AutoUpdate\.addBad\(/)
  assert.match(swift, /hotUpdateApply == "next-launch"/)
  assert.match(swift, /WebBundleStore\.confirmReady\(\)/)
})
