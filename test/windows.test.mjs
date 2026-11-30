import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { normalizeSpec, placeBounds, clampToArea, validRoute, popupOptions } = require('../templates/desktop/lib/windows.js')
const { normalizeTray, normalizeQuitGuard, PRIVACY_PANES } = require('../templates/desktop/lib/system.js')
const { PERMISSION_SETTINGS } = require('../templates/desktop/lib/privacy.js')
const { menuTemplate, normalizeLabels } = require('../templates/desktop/lib/menu.js')
const upgrade = require('../templates/desktop/lib/upgrade.js')

test('多窗口：route 只能是本站点路径', () => {
  for (const ok of ['/', '/float/transcript', '/a?b=1#c']) assert.equal(validRoute(ok), true, ok)
  for (const bad of ['//evil.com/x', 'https://evil.com', 'javascript:alert(1)', '/a b', '/x\\y', 'float', '/javascript:x']) {
    assert.equal(validRoute(bad), false, bad)
  }
})

test('多窗口：参数校验；overlay 只能由主窗口打开', () => {
  const base = { id: 'transcript', route: '/float', kind: 'floating', bounds: { width: 360, height: 220 } }
  assert.equal(normalizeSpec(base, { fromMain: false }).alwaysOnTop, false)
  assert.throws(() => normalizeSpec({ ...base, id: 'main' }, { fromMain: true }), /不能是 main/)
  assert.throws(() => normalizeSpec({ ...base, id: 'Bad_Id' }, { fromMain: true }), /小写字母/)
  assert.throws(() => normalizeSpec({ ...base, route: 'https://x.com' }, { fromMain: true }), /本站点路径/)
  assert.throws(() => normalizeSpec({ ...base, kind: 'popup' }, { fromMain: true }), /kind/)
  assert.throws(() => normalizeSpec({ ...base, bounds: { width: 20, height: 220 } }, { fromMain: true }), /width/)
  assert.doesNotThrow(() => normalizeSpec({ ...base, bounds: { width: 36, height: 64 } }, { fromMain: true }), '收起的工具条')
  const overlay = { id: 'annotation', route: '/annotate', kind: 'overlay' }
  assert.throws(() => normalizeSpec(overlay, { fromMain: false }), /只能由主窗口或普通窗口（panel）打开/)
  assert.equal(normalizeSpec(overlay, { fromMain: true }).alwaysOnTop, true)
})

test('多窗口：按锚点放进工作区，大于工作区时收缩', () => {
  const work = { x: 0, y: 25, width: 1440, height: 875 }
  assert.deepEqual(placeBounds({ width: 360, height: 220, anchor: 'bottom-right' }, work), { x: 1064, y: 664, width: 360, height: 220 })
  assert.deepEqual(placeBounds({ width: 360, height: 220, anchor: 'top-right' }, work), { x: 1064, y: 41, width: 360, height: 220 })
  assert.deepEqual(placeBounds({ width: 400, height: 300, anchor: 'center' }, work), { x: 520, y: 313, width: 400, height: 300 })
  assert.deepEqual(placeBounds({ width: 9999, height: 220, x: 10, y: 10 }, work), { x: 10, y: 10, width: 1440, height: 220 })
})

test('系统集成：托盘菜单校验；隐私设置面板齐全', () => {
  assert.deepEqual(normalizeTray({ visible: true, items: [{ id: 'start-recording', label: '开始录音' }] }).items,
    [{ id: 'start-recording', label: '开始录音', enabled: true }])
  assert.throws(() => normalizeTray({ visible: 'yes' }), /布尔/)
  assert.throws(() => normalizeTray({ visible: true, items: [{ id: 'X', label: 'a' }] }), /小写字母/)
  assert.throws(() => normalizeTray({ visible: true, items: [{ id: 'a', label: '' }] }), /label/)
  for (const os of ['darwin', 'win32']) {
    assert.deepEqual(Object.keys(PRIVACY_PANES[os]).sort(), ['microphone', 'notifications', 'screen', 'systemAudio'])
  }
})

test('系统声音设置页：Permissions.openSettings 与 SystemShell.openPrivacySettings 打开同一页，且是「仅系统录音」（kTCCServiceAudioCapture）', () => {
  for (const os of ['darwin', 'win32']) {
    assert.equal(PERMISSION_SETTINGS[os].systemAudio, PRIVACY_PANES[os].systemAudio)
    assert.equal(PERMISSION_SETTINGS[os].microphone, PRIVACY_PANES[os].microphone)
  }
  // audiotee 用 Core Audio process tap：授权是 AudioCapture，不是屏幕录制（旧扩展开的是 Privacy_ScreenCapture）
  assert.match(PRIVACY_PANES.darwin.systemAudio, /\?Privacy_AudioCapture$/)
  assert.notEqual(PRIVACY_PANES.darwin.systemAudio, PRIVACY_PANES.darwin.screen)
})

test('多窗口：不被采集 / 不可聚焦 / 指定显示器的参数', () => {
  const overlay = normalizeSpec({ id: 'annotation', route: '/#/annotation', kind: 'overlay', excludeFromCapture: true, focusable: false, displayId: '1' }, { fromMain: true })
  assert.equal(overlay.excludeFromCapture, true)
  assert.equal(overlay.focusable, false)
  assert.equal(overlay.displayId, '1')
  const plain = normalizeSpec({ id: 'mini', route: '/mini', kind: 'floating', bounds: { width: 300, height: 200 } }, { fromMain: false })
  assert.deepEqual([plain.excludeFromCapture, plain.focusable, plain.displayId, plain.transparent], [false, true, null, false])
  assert.equal(normalizeSpec({ id: 'tools', route: '/t', kind: 'floating', transparent: true, bounds: { width: 300, height: 120 } }, { fromMain: true }).transparent, true)
  assert.equal(normalizeSpec({ id: 'chat', route: '/c', kind: 'panel', transparent: true, bounds: { width: 300, height: 200 } }, { fromMain: true }).transparent, false, 'panel 有系统边框，不做透明')
  assert.throws(() => normalizeSpec({ id: 'annotation', route: '/a', kind: 'overlay', displayId: 'screen:1:0' }, { fromMain: true }), /displayId/)
})

test('多窗口：setBounds 不让窗口整个跑出工作区', () => {
  const area = { x: 0, y: 25, width: 1512, height: 957 }
  assert.deepEqual(clampToArea({ x: -730, y: 834, width: 770, height: 64 }, area), { x: 0, y: 834, width: 770, height: 64 })
  assert.deepEqual(clampToArea({ x: 1400, y: 980, width: 770, height: 64 }, area), { x: 742, y: 918, width: 770, height: 64 })
  assert.deepEqual(clampToArea({ x: 100, y: 100, width: 300, height: 200 }, area), { x: 100, y: 100, width: 300, height: 200 })
})

test('托盘：role 项由外壳处理（显示 / 退出 / 分隔），有 role 时不再自动追加', () => {
  const spec = normalizeTray({ visible: true, tooltip: 'Demo', items: [
    { role: 'show', label: '打开 Demo' }, { id: 'start-recording', label: '开始录音' }, { role: 'separator' }, { role: 'quit', label: '退出 Demo' },
  ] })
  assert.equal(spec.roles, true)
  assert.deepEqual(spec.items.map(i => i.role ?? i.id), ['show', 'start-recording', 'separator', 'quit'])
  assert.equal(normalizeTray({ visible: true, items: [{ id: 'a', label: 'A' }] }).roles, false)
  assert.throws(() => normalizeTray({ visible: true, items: [{ role: 'reload', label: 'x' }] }), /role/)
  assert.throws(() => normalizeTray({ visible: true, items: [{ role: 'quit' }] }), /label/)
})

test('退出确认：reason 为 null 即放行；等待收尾必须给超时对话框的文字', () => {
  assert.equal(normalizeQuitGuard({ reason: null }), null)
  const plain = normalizeQuitGuard({ reason: '正在上课' })
  assert.deepEqual([plain.waitMs, plain.cancelLabel, plain.confirmLabel, plain.timeout], [0, '取消', '仍然退出', null])
  const wait = normalizeQuitGuard({ reason: '正在录音', detail: '会先保存录音', cancelLabel: '取消', confirmLabel: '保存并退出', waitMs: 8000,
    timeout: { message: '录音还没保存完', cancelLabel: '取消', confirmLabel: '仍然退出' } })
  assert.equal(wait.waitMs, 8000)
  assert.equal(wait.timeout.message, '录音还没保存完')
  assert.throws(() => normalizeQuitGuard({ reason: '录音', waitMs: 8000 }), /timeout/)
  assert.throws(() => normalizeQuitGuard({ reason: '录音', waitMs: 60_000, timeout: wait.timeout }), /waitMs/)
  assert.throws(() => normalizeQuitGuard({ reason: '' }), /reason/)
  assert.throws(() => normalizeQuitGuard({ reason: 'x'.repeat(81) }), /reason/)
})

test('应用菜单：文字来自网页；没开发者工具时收起「显示」菜单，缩放挪进「窗口」', () => {
  const labels = normalizeLabels({ edit: '编辑', copy: '拷贝', window: '窗口', quit: '退出' })
  const dev = menuTemplate({ platform: 'darwin', appName: 'Demo', devTools: true, labels })
  assert.equal(dev[0].label, 'Demo', 'macOS 应用菜单在第 0 位')
  assert.deepEqual(dev.map(m => m.label), ['Demo', '编辑', 'View', '窗口'])
  assert.ok(dev[2].submenu.some(item => item.role === 'toggleDevTools'))
  assert.deepEqual(dev[1].submenu.find(item => item.role === 'copy'), { role: 'copy', label: '拷贝' })
  assert.deepEqual(dev[1].submenu.find(item => item.role === 'paste'), { role: 'paste' }, '没给文字的项用系统语言')
  const prod = menuTemplate({ platform: 'darwin', appName: 'Demo', devTools: false, labels })
  assert.deepEqual(prod.map(m => m.label), ['Demo', '编辑', '窗口'])
  assert.ok(prod.at(-1).submenu.some(item => item.role === 'zoomIn'))
  assert.ok(!JSON.stringify(prod).includes('reload'), '正式环境不能 ⌘R 重载（录音会断）')
  const win = menuTemplate({ platform: 'win32', appName: 'Demo', devTools: false, labels: {} })
  assert.deepEqual(win.map(m => m.label), ['File', 'Edit', 'Window'])
  assert.ok(win[0].submenu.some(item => item.role === 'quit'), 'Windows 的退出在「文件」里')
  assert.throws(() => normalizeLabels({ bogus: 'x' }), /未知/)
  assert.throws(() => normalizeLabels({ copy: '' }), /1~60/)
})

test('自绘窗口：名字必须是窗口 id，只认尺寸与 frame', () => {
  assert.deepEqual(popupOptions('demo-assistant', 'popup,width=440,height=680,minWidth=320,minHeight=400,frame=no'),
    { frame: false, width: 440, height: 680, minWidth: 320, minHeight: 400 })
  assert.deepEqual(popupOptions('chat', 'width=99999,nodeIntegration=yes,preload=/x.js'), { frame: true })
  for (const bad of ['', 'main', 'Bad', '_blank', '../x']) assert.equal(popupOptions(bad, ''), null, bad)
})

test('旧外壳升级：接过本地站点端口（只迁一次）；安装收据格式与旧外壳一致', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-upgrade-'))
  fs.writeFileSync(path.join(dir, 'local-site-port'), '51234')
  assert.equal(upgrade.adoptLegacySitePort(dir, 'local-site-port'), 51234)
  assert.equal(fs.readFileSync(path.join(dir, 'appshell-site-port'), 'utf8'), '51234')
  assert.ok(fs.existsSync(path.join(dir, 'local-site-port.migrated')))
  assert.equal(upgrade.adoptLegacySitePort(dir, 'local-site-port'), null, '第二次没有可迁的')
  fs.writeFileSync(path.join(dir, 'local-site-port'), 'garbage')
  assert.equal(upgrade.adoptLegacySitePort(dir, 'local-site-port'), null)
  assert.equal(fs.readFileSync(path.join(dir, 'appshell-site-port'), 'utf8'), '51234', '坏值不覆盖')

  // Demo 旧外壳写的指纹：[site.origin, api.target, api.base_path, tls_servername='']
  const environment = { publicOrigin: 'https://example.com', apiTarget: 'https://example.com', apiPath: '/api/v1' }
  assert.equal(upgrade.environmentFingerprint(environment), JSON.stringify(['https://example.com', 'https://example.com', '/api/v1', '']))
  const exe = path.join(dir, 'exe'); fs.writeFileSync(exe, 'binary')
  const receiptPath = path.join(dir, 'receipt.json')
  const calls = []
  const session = { clearStorageData: async () => calls.push('storage'), clearCache: async () => calls.push('cache') }
  const run = (env = environment) => upgrade.resetSessionIfEnvironmentChanged({ platform: 'darwin', isPackaged: true, receiptPath, executablePath: exe, environment: env, session })
  assert.equal(await run(), true, '没有收据：保守清一次')
  assert.equal(await run(), false)
  assert.deepEqual(calls, ['storage', 'cache'], '同环境同安装：什么都不清')
  fs.writeFileSync(exe, 'binary v2')
  assert.equal(await run(), false)
  assert.deepEqual(calls.slice(2), ['cache'], '换了安装包只清缓存')
  assert.equal(await run({ ...environment, apiTarget: 'https://preview-api.example.com' }), true)
  assert.deepEqual(calls.slice(3), ['storage', 'cache'], '换环境清会话数据')
  assert.equal(await upgrade.resetSessionIfEnvironmentChanged({ platform: 'win32', isPackaged: true, receiptPath, executablePath: exe, environment, session }), false)
  fs.rmSync(dir, { recursive: true, force: true })
})
