// 能力组 workspace / textExtract（桌面）：路径安全、排除规则、读写的乐观并发、同步扫描与直传、
// 脚本执行策略（本机确认、超时、取消、输出上限）、旧外壳记录迁移，以及配置校验。
// 用例都在临时目录里真跑文件系统；Office 夹具在用例里用最小 zip 写出来。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { parseConfig } from '../src/config.mjs'
import { desktopShellJson, DESKTOP_CAPABILITIES } from '../src/desktop.mjs'
import { environment } from '../src/config.mjs'

const require = createRequire(import.meta.url)
const {
  LIMITS, createWorkspace, isWithinRoot, normalizeRelativePath, compileIgnoreRules, compileSearchGlob, isIgnoredPath,
  cleanIgnoreRules, checkUrl, defaultDeviceName,
} = require('../templates/desktop/lib/workspace.js')
const { extractText, extractDocxText, extractPptxText, ooxmlText } = require('../templates/desktop/lib/textExtract.js')

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_IGNORE = ['.git/', 'node_modules/', '.DS_Store', '*.env', '.venv/', 'dist/', 'build/']
const sha = data => crypto.createHash('sha256').update(typeof data === 'string' ? Buffer.from(data, 'utf8') : data).digest('hex')
const code = expected => error => {
  assert.match(error.message, new RegExp(`^\\[${expected}\\] `), `期望 [${expected}]，实际 ${error.message}`)
  return true
}

function crc32(buf) {
  let crc = 0xffffffff
  for (const byte of buf) {
    crc ^= byte
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** 最小 zip 写入（deflate），只为生成 docx / pptx 夹具。 */
function makeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, 'utf8')
    const data = zlib.deflateRawSync(raw)
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, data)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const DOCX_XML = '<?xml version="1.0"?><w:document xmlns:w="x"><w:body>'
  + '<w:p><w:pPr/><w:r><w:t>项目周报</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t xml:space="preserve">进展 &amp; 风险</w:t></w:r><w:r><w:tab/><w:t>A&lt;B</w:t></w:r></w:p>'
  + '</w:body></w:document>'
const slide = text => `<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`

/** 测试用的工作区：pickFolder / confirm / fetch / trash 都可替换；Node 脚本用测试进程自己的 node。 */
function harness(userDataDir, overrides = {}) {
  const calls = { confirm: [], fetch: [], trash: [] }
  let picked = null
  let confirmAnswer = true
  const deps = {
    userDataDir,
    config: { allowedHosts: ['bucket.example.com'], defaultIgnore: DEFAULT_IGNORE, legacyImport: null },
    textExtract: true,
    pickFolder: async () => picked,
    confirm: async options => { calls.confirm.push(options); return confirmAnswer },
    trash: async file => { calls.trash.push(file); await fsp.rm(file) },
    fetch: async (url, init) => { calls.fetch.push({ url, init }); return new Response('', { status: 200 }) },
    forkNode: (script, args, options) => spawn(process.execPath, [script, ...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] }),
    hostname: () => 'Box.local',
    ...overrides,
  }
  const ws = createWorkspace(deps)
  return {
    ws, calls,
    pickNext: dir => { picked = dir },
    answer: value => { confirmAnswer = value },
    async bind(dir, extra = {}) {
      picked = dir
      const { workspace } = await ws.pick(extra)
      return workspace.workspaceId
    },
  }
}

async function tempDir(prefix) {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

// ─── 纯函数 ──────────────────────────────────────────────────────

test('工作区：相对路径收敛——拒绝 ..、绝对路径、盘符与反斜杠，空串只在允许根目录时通过', () => {
  assert.equal(normalizeRelativePath('', true), '')
  assert.equal(normalizeRelativePath('docs/a.md', false), 'docs/a.md')
  assert.equal(normalizeRelativePath('docs/', true), 'docs')
  for (const bad of ['../x', 'a/../../b', '/etc/passwd', 'C:\\x', 'C:/x', 'a\\b', '\\\\server\\share']) {
    assert.throws(() => normalizeRelativePath(bad, false), code('path_outside'), bad)
  }
  for (const bad of ['a//b', './a', 'a/./b', 'a\0b']) assert.throws(() => normalizeRelativePath(bad, false), code('invalid_argument'), bad)
  assert.throws(() => normalizeRelativePath('', false), code('invalid_argument'))
  assert.throws(() => normalizeRelativePath('a'.repeat(1025), false), code('invalid_argument'))
  assert.throws(() => normalizeRelativePath(7, false), code('invalid_argument'))
  const root = path.join(path.sep, 'u', 'proj')
  assert.equal(isWithinRoot(root, root), true)
  assert.equal(isWithinRoot(root, path.join(root, 'a')), true)
  assert.equal(isWithinRoot(root, `${root}-other`), false, '同名前缀的兄弟目录不算根目录内')
  assert.equal(isWithinRoot(root, path.join(path.sep, 'u', 'PROJ', 'a')), false)
})

test('工作区：排除规则（gitignore 子集）——默认 + 自定义、取反、锚定、目录、祖先排除；搜索 glob', () => {
  const matcher = compileIgnoreRules([...DEFAULT_IGNORE, '*.log', '!keep.log', '/secret/', 'docs/**/draft-*.md'])
  assert.equal(matcher.ignores('.git', true), true)
  assert.equal(matcher.ignores('pkg/node_modules', true), true)
  assert.equal(matcher.ignores('.env', false), true)
  assert.equal(matcher.ignores('config/prod.env', false), true)
  assert.equal(matcher.ignores('dist', true), true)
  assert.equal(matcher.ignores('dist', false), false)
  assert.equal(matcher.ignores('a/b/c.log', false), true)
  assert.equal(matcher.ignores('keep.log', false), false)
  assert.equal(matcher.ignores('secret', true), true)
  assert.equal(matcher.ignores('a/secret', true), false)
  assert.equal(matcher.ignores('docs/x/y/draft-1.md', false), true)
  assert.equal(isIgnoredPath(matcher, 'node_modules/pkg/index.js', false), true)
  assert.equal(isIgnoredPath(matcher, 'src/index.ts', false), false)
  assert.equal(compileIgnoreRules(['# x', '', '   ']).ignores('x', false), false)
  assert.equal(compileSearchGlob('*.md')('a/b/c.md'), true)
  assert.equal(compileSearchGlob('*.md')('a/b/c.txt'), false)
  assert.equal(compileSearchGlob('**/*.md')('c.md'), true)
  assert.equal(compileSearchGlob('**/*.md')('x/y/c.md'), true)
  assert.equal(compileSearchGlob(''), null)
  assert.deepEqual(cleanIgnoreRules([' a ', 'a', '', 7, 'x'.repeat(257), 'b']), ['a', 'b'])
  assert.equal(cleanIgnoreRules(Array.from({ length: 900 }, (_, i) => `r${i}`)).length, LIMITS.ignoreRulesMax)
  assert.equal(defaultDeviceName('Joes-MacBook-Pro.local', 'darwin'), 'Joes-MacBook-Pro')
  assert.equal(defaultDeviceName('', 'win32'), 'Windows PC')
})

test('工作区：直传 / 下载地址只接受 https 与 allowedHosts 里的域名（含子域）', () => {
  const hosts = ['aliyuncs.com']
  assert.equal(checkUrl('https://bucket.oss-cn-beijing.aliyuncs.com/x?a=1', hosts), 'https://bucket.oss-cn-beijing.aliyuncs.com/x?a=1')
  assert.equal(checkUrl('https://aliyuncs.com/', hosts), 'https://aliyuncs.com/')
  for (const bad of ['http://bucket.aliyuncs.com/', 'https://evilaliyuncs.com/', 'https://aliyuncs.com.evil.cn/', 'https://u:p@bucket.aliyuncs.com/', 'file:///etc/passwd']) {
    assert.throws(() => checkUrl(bad, hosts), code('host_not_allowed'), bad)
  }
  assert.throws(() => checkUrl('not a url', hosts), code('invalid_argument'))
})

test('文本提取：docx 段落 / 实体 / 制表符，pptx 按页序，PDF 与二进制明确不支持', () => {
  const docx = makeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': DOCX_XML })
  assert.equal(extractDocxText(docx), '项目周报\n进展 & 风险\tA<B')
  assert.deepEqual(extractText('周报.docx', docx), { text: '项目周报\n进展 & 风险\tA<B', extracted: true, format: 'docx' })
  const pptx = makeZip({ 'ppt/slides/slide10.xml': slide('十'), 'ppt/slides/slide2.xml': slide('二'), 'ppt/slides/slide1.xml': slide('一') })
  const text = extractPptxText(pptx)
  assert.ok(text.indexOf('一') < text.indexOf('二') && text.indexOf('二') < text.indexOf('十'))
  assert.match(text, /--- 第 10 页 ---/)
  assert.equal(ooxmlText('<a:p><a:r><a:t>x</a:t></a:r><a:br/><a:r><a:t>y</a:t></a:r></a:p>', 'a'), 'x\ny')
  assert.throws(() => extractText('a.pdf', Buffer.from('%PDF-1.7')), /暂不支持读取 PDF 正文/)
  for (const [name, buf] of [['a.dat', Buffer.from([1, 0, 2])], ['a.png', Buffer.from('x')], ['a.docx', Buffer.from('not a zip')], ['a.docx', makeZip({ 'other.xml': '<x/>' })]]) {
    assert.throws(() => extractText(name, buf), error => error.kind === 'unsupported_format', name)
  }
  assert.deepEqual(extractText('a.md', Buffer.from('\uFEFF# 标题')), { text: '# 标题', extracted: false, format: 'text' })
})

// ─── 授权与只读原语 ─────────────────────────────────────────────────

test('工作区：授权只来自目录选择框；页面只拿到 workspaceId 与文件夹名；tag / 规则 / 释放', async () => {
  const base = await tempDir('appshell-ws-grant-')
  try {
    const root = path.join(base, 'proj')
    await fsp.mkdir(root)
    const h = harness(path.join(base, 'userData'))
    h.pickNext(null)
    assert.deepEqual(await h.ws.pick({}), { workspace: null }, '取消选择不建授权')
    assert.deepEqual(await h.ws.list(), { workspaces: [] })
    h.pickNext(root)
    const { workspace } = await h.ws.pick({ tag: 'p1', ignore: ['*.tmp', '', '*.tmp'] })
    assert.deepEqual(workspace, { workspaceId: workspace.workspaceId, name: 'proj', tag: 'p1', ignore: ['*.tmp'], scriptsAllowed: false, createdAt: workspace.createdAt })
    assert.match(workspace.workspaceId, /^[0-9a-f-]{36}$/)
    assert.ok(!JSON.stringify(await h.ws.list()).includes(base), '列表里没有绝对路径')
    const identity = await h.ws.identity()
    assert.equal(identity.deviceName, 'Box')
    assert.equal((await harness(path.join(base, 'userData')).ws.identity()).deviceId, identity.deviceId, '设备标识持久化')
    assert.equal((await h.ws.setTag({ workspaceId: workspace.workspaceId, tag: 'p2' })).workspace.tag, 'p2')
    assert.deepEqual((await h.ws.setIgnore({ workspaceId: workspace.workspaceId, rules: ['*.bak'] })).workspace.ignore, ['*.bak'])
    await assert.rejects(h.ws.setTag({ workspaceId: workspace.workspaceId }), code('invalid_argument'))
    await assert.rejects(h.ws.setTag({ workspaceId: workspace.workspaceId, tag: 'x'.repeat(129) }), code('invalid_argument'))
    await assert.rejects(h.ws.files({ workspaceId: '../etc' }), code('invalid_argument'))
    await assert.rejects(h.ws.files({ workspaceId: crypto.randomUUID() }), code('unknown_workspace'))
    await h.ws.setState({ workspaceId: workspace.workspaceId, state: { a: 1 } })
    assert.deepEqual(await h.ws.release({ workspaceId: workspace.workspaceId }), { released: true })
    assert.deepEqual(await h.ws.release({ workspaceId: workspace.workspaceId }), { released: false })
    await assert.rejects(h.ws.getState({ workspaceId: workspace.workspaceId }), code('unknown_workspace'))
    assert.equal(fs.existsSync(path.join(base, 'userData', 'appshell-workspaces', 'state', `${workspace.workspaceId}.json`)), false, '释放时清掉状态')
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

test('工作区：列出 / 读取 / 搜索 / 统计——越界与符号链接逃逸、排除、特殊文件、分页', async () => {
  const base = await tempDir('appshell-ws-read-')
  try {
    const root = path.join(base, 'proj')
    const outside = path.join(base, 'outside')
    await fsp.mkdir(path.join(root, 'docs', 'deep'), { recursive: true })
    await fsp.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await fsp.mkdir(path.join(root, '.git'), { recursive: true })
    await fsp.mkdir(outside)
    await fsp.writeFile(path.join(root, 'README.md'), '# 项目\n预算 120 万\n')
    await fsp.writeFile(path.join(root, 'docs', 'plan.md'), '第一行\n预算：待定\n')
    await fsp.writeFile(path.join(root, 'docs', 'deep', 'notes.txt'), 'deep note\n')
    await fsp.writeFile(path.join(root, 'docs', 'report.docx'), makeZip({ 'word/document.xml': DOCX_XML }))
    await fsp.writeFile(path.join(root, 'app.log'), '预算 log\n')
    await fsp.writeFile(path.join(root, '.env'), 'SECRET=预算\n')
    await fsp.writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), '预算')
    await fsp.writeFile(path.join(root, '.git', 'config'), '预算')
    await fsp.writeFile(path.join(root, 'image.bin'), Buffer.from([0, 1, 2, 3]))
    await fsp.writeFile(path.join(root, '中文.txt'), '你好'.repeat(5000))
    await fsp.writeFile(path.join(outside, 'secret.txt'), '预算 outside')
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'))
    fs.symlinkSync(outside, path.join(root, 'escape-dir'), 'dir')
    fs.symlinkSync(path.join(root, 'README.md'), path.join(root, 'inside-link.md'))
    if (process.platform !== 'win32') spawn('mkfifo', [path.join(root, 'pipe.fifo')])
    await new Promise(resolve => setTimeout(resolve, 100))

    const h = harness(path.join(base, 'userData'))
    const workspaceId = await h.bind(root, { ignore: ['*.log'] })
    const files = payload => h.ws.files({ workspaceId, ...payload })

    const top = await files({})
    assert.deepEqual(top.entries.map(e => e.path), ['docs', 'README.md', 'image.bin', 'inside-link.md', '中文.txt'], '排除、越界链接、FIFO 都不出现')
    assert.equal(top.cursor, null)
    assert.deepEqual((await files({ dir: 'docs', depth: 8 })).entries.map(e => e.path), ['docs/deep', 'docs/deep/notes.txt', 'docs/plan.md', 'docs/report.docx'])
    const page1 = await files({ depth: 8, limit: 2 })
    assert.equal(page1.entries.length, 2)
    const page2 = await files({ depth: 8, limit: 2, cursor: page1.cursor })
    assert.notEqual(page2.entries[0].path, page1.entries[0].path)
    await assert.rejects(files({ cursor: 'garbage' }), code('invalid_argument'))
    await assert.rejects(files({ depth: 99 }), code('invalid_argument'))
    await assert.rejects(files({ dir: '../outside' }), code('path_outside'))
    await assert.rejects(files({ dir: 'escape-dir' }), code('path_outside'))
    await assert.rejects(files({ dir: 'node_modules' }), code('not_found'))
    await assert.rejects(files({ dir: 'README.md' }), code('invalid_argument'))

    const read = payload => h.ws.read({ workspaceId, encoding: 'utf8', ...payload })
    await assert.rejects(read({ path: 'escape.txt' }), code('path_outside'))
    await assert.rejects(read({ path: '../outside/secret.txt' }), code('path_outside'))
    await assert.rejects(read({ path: path.join(outside, 'secret.txt') }), code('path_outside'))
    for (const hidden of ['.env', 'app.log', 'node_modules/pkg/index.js', '.git/config', 'missing.md']) await assert.rejects(read({ path: hidden }), code('not_found'), hidden)
    if (process.platform !== 'win32') await assert.rejects(read({ path: 'pipe.fifo' }), code('invalid_argument'), '特殊文件不读')
    await assert.rejects(read({ path: 'image.bin', textOnly: true }), code('unsupported_format'))
    await assert.rejects(read({ path: 'README.md', maxBytes: 4 }), code('too_large'))
    const raw = await h.ws.read({ workspaceId, path: 'image.bin', encoding: 'base64' })
    assert.deepEqual(raw, { content: 'AAECAw==', encoding: 'base64', sha256: sha(Buffer.from([0, 1, 2, 3])), size: 4, modifiedAt: raw.modifiedAt })
    assert.match((await read({ path: 'inside-link.md' })).content, /预算 120 万/)

    const extract = payload => h.ws.extract({ workspaceId, maxChars: 8000, ...payload })
    const first = await extract({ path: '中文.txt' })
    assert.equal(first.text.length, 8000)
    assert.deepEqual([first.totalChars, first.nextOffset, first.extracted, first.format], [10000, 8000, false, 'text'])
    const rest = await extract({ path: '中文.txt', offset: first.nextOffset })
    assert.deepEqual([rest.text.length, rest.nextOffset], [2000, -1])
    assert.deepEqual((await extract({ path: 'docs/report.docx' })).text, '项目周报\n进展 & 风险\tA<B')
    await assert.rejects(extract({ path: 'image.bin' }), code('unsupported_format'))
    await assert.rejects(extract({ path: 'escape.txt' }), code('path_outside'))
    await assert.rejects(h.ws.extract({ workspaceId, path: 'README.md' }), code('invalid_argument'), 'maxChars 必填')

    const search = payload => h.ws.search({ workspaceId, ...payload })
    assert.deepEqual((await search({ query: '预算' })).hits.map(m => `${m.path}:${m.line}`), ['README.md:2', 'inside-link.md:2', 'docs/plan.md:2'])
    assert.deepEqual((await search({ query: 'plan' })).hits[0], { path: 'docs/plan.md', line: 0, text: '' })
    assert.deepEqual((await search({ query: 'DEEP', caseSensitive: true })).hits, [])
    assert.ok((await search({ query: 'DEEP' })).hits.some(m => m.path === 'docs/deep/notes.txt'))
    assert.deepEqual((await search({ query: '^预算', regex: true, glob: 'docs/*.md' })).hits, [{ path: 'docs/plan.md', line: 2, text: '预算：待定' }])
    const limited = await search({ query: '预算', limit: 1 })
    assert.deepEqual([limited.hits.length, limited.truncated], [1, true])
    await assert.rejects(search({ query: '(', regex: true }), code('invalid_argument'))
    await assert.rejects(search({ query: '' }), code('invalid_argument'))

    // ReDoS：页面传的灾难性正则不能卡死主进程，超时按 [timeout] 回报。
    // 临时文件放在根目录，跑完删掉，前面/后面的列表与统计断言不受影响。
    // 行总长必须正好 4000：搜索只取前 4000 字符，写成 4000 个 a 再加 ! 会把 ! 截掉、反而匹配成功。
    const redosPath = path.join(root, 'zz-redos.txt')
    await fsp.writeFile(redosPath, `${'a'.repeat(3999)}!`)
    const redosStarted = Date.now()
    await assert.rejects(search({ query: '^(a+)+$', regex: true, timeoutMs: 500 }), code('timeout'))
    assert.ok(Date.now() - redosStarted < 3000, `ReDoS 应在几秒内结束，实际 ${Date.now() - redosStarted}ms`)
    await fsp.rm(redosPath, { force: true })

    assert.deepEqual(await h.ws.stats({ workspaceId }), { fileCount: 7, totalBytes: (await h.ws.stats({ workspaceId })).totalBytes, truncated: false })
    assert.deepEqual(await h.ws.stat({ workspaceId, path: '.env' }), { exists: false, isDir: false, size: 0, modifiedAt: 0 }, '排除的路径当不存在')
    assert.equal((await h.ws.stat({ workspaceId, path: 'docs' })).isDir, true)
    await assert.rejects(h.ws.stat({ workspaceId, path: 'escape.txt' }), code('path_outside'))

    const gone = await h.bind(path.join(base, 'proj-gone-later'), {}).catch(error => error)
    assert.match(gone.message, /^\[unavailable\]/, '选到不存在的目录不建授权')
    await fsp.mkdir(path.join(base, 'temp-root'))
    const temp = await h.bind(path.join(base, 'temp-root'))
    await fsp.rm(path.join(base, 'temp-root'), { recursive: true })
    await assert.rejects(h.ws.files({ workspaceId: temp }), code('unavailable'), '文件夹被删后回 unavailable')
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

// ─── 写入 ─────────────────────────────────────────────────────

test('工作区：写入的乐观并发——只许新建 / 摘要一致才覆盖；越界、链接逃逸、排除、非纯文本一律拒绝', async () => {
  const base = await tempDir('appshell-ws-write-')
  try {
    const root = path.join(base, 'proj')
    const outside = path.join(base, 'outside')
    await fsp.mkdir(path.join(root, 'docs'), { recursive: true })
    await fsp.mkdir(outside)
    await fsp.writeFile(path.join(root, 'docs', 'plan.md'), '预算：待定\n')
    await fsp.writeFile(path.join(outside, 'secret.txt'), 'outside')
    await fsp.writeFile(path.join(root, 'image.bin'), Buffer.from([0, 1, 2, 3]))
    await fsp.writeFile(path.join(root, 'binary.md'), Buffer.from([0, 1, 2, 3]))
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'))
    fs.symlinkSync(outside, path.join(root, 'escape-dir'), 'dir')
    const h = harness(path.join(base, 'userData'))
    const workspaceId = await h.bind(root, { ignore: ['*.log'] })
    const write = payload => h.ws.write({ workspaceId, encoding: 'utf8', textOnly: true, expectSha256: null, ...payload })

    assert.deepEqual(await write({ path: 'notes/2026/todo.md', content: '- 发布\n' }), { sha256: sha('- 发布\n'), size: Buffer.byteLength('- 发布\n'), created: true })
    assert.equal(await fsp.readFile(path.join(root, 'notes', '2026', 'todo.md'), 'utf8'), '- 发布\n')
    await assert.rejects(write({ path: 'notes/2026/todo.md', content: 'x' }), code('conflict'), '已存在时 null 不覆盖')
    await assert.rejects(write({ path: 'new.md', content: 'x', expectSha256: 'a'.repeat(64) }), code('conflict'), '不存在时给了摘要')
    await assert.rejects(h.ws.write({ workspaceId, path: 'x.md', content: 'x', encoding: 'utf8' }), code('invalid_argument'), 'expectSha256 必须显式给')

    const file = path.join(root, 'docs', 'plan.md')
    const before = await fsp.readFile(file, 'utf8')
    await assert.rejects(write({ path: 'docs/plan.md', content: '新', expectSha256: 'a'.repeat(64) }), code('conflict'))
    assert.equal(await fsp.readFile(file, 'utf8'), before)
    assert.equal((await write({ path: 'docs/plan.md', content: '预算：120 万\n', expectSha256: sha(before) })).created, false)
    assert.deepEqual((await fsp.readdir(path.join(root, 'docs'))).filter(name => name.includes('appshell')), [], '不留临时文件')

    await assert.rejects(write({ path: '../outside/x.md', content: 'x' }), code('path_outside'))
    await assert.rejects(write({ path: 'escape.txt', content: 'x', expectSha256: sha('outside') }), code('path_outside'))
    await assert.rejects(write({ path: 'escape-dir/new.md', content: 'x' }), code('path_outside'))
    for (const hidden of ['.git/config', '.env', 'run.log']) await assert.rejects(write({ path: hidden, content: 'x' }), code('not_found'), hidden)
    await assert.rejects(write({ path: 'report.docx', content: 'x' }), code('unsupported_format'))
    await assert.rejects(write({ path: 'binary.md', content: 'x', expectSha256: sha(Buffer.from([0, 1, 2, 3])) }), code('unsupported_format'), '不覆盖二进制内容')
    await assert.rejects(write({ path: 'docs', content: 'x', expectSha256: 'a'.repeat(64) }), code('invalid_argument'))
    await assert.rejects(write({ path: 'b.md', content: 'x', encoding: 'base64' }), code('invalid_argument'), 'textOnly 只接受 utf8')
    assert.equal(await fsp.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside')
    assert.equal(fs.existsSync(path.join(outside, 'new.md')), false)

    const bin = await h.ws.write({ workspaceId, path: 'assets/a.bin', content: 'CQgH', encoding: 'base64', expectSha256: null })
    assert.equal(bin.sha256, sha(Buffer.from([9, 8, 7])), '非 textOnly 可写二进制')

    await assert.rejects(h.ws.remove({ workspaceId, path: 'assets/a.bin', expectSha256: 'a'.repeat(64) }), code('conflict'))
    assert.deepEqual(await h.ws.remove({ workspaceId, path: 'assets/a.bin', expectSha256: bin.sha256 }), { removed: true })
    assert.equal(h.calls.trash.length, 1)
    assert.deepEqual(await h.ws.remove({ workspaceId, path: 'assets/a.bin', expectSha256: bin.sha256 }), { removed: false })
    await assert.rejects(h.ws.remove({ workspaceId, path: 'escape.txt', expectSha256: sha('outside') }), code('path_outside'))
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

// ─── 同步：扫描、直传、下载、状态 ───────────────────────────────────

test('工作区：同步扫描带摘要缓存；直传表单最后放文件、主机白名单；下载校验摘要与本地期望；state 读写', async () => {
  const base = await tempDir('appshell-ws-sync-')
  try {
    const root = path.join(base, 'proj')
    await fsp.mkdir(path.join(root, 'docs'), { recursive: true })
    await fsp.mkdir(path.join(root, '.git'), { recursive: true })
    await fsp.writeFile(path.join(root, 'docs', 'plan.md'), '计划\n')
    await fsp.writeFile(path.join(root, 'image.png'), Buffer.from([0, 1, 2, 3]))
    await fsp.writeFile(path.join(root, 'run.log'), 'log')
    await fsp.writeFile(path.join(root, '.git', 'HEAD'), 'ref')
    let body = Buffer.from('云端内容')
    let status = 200
    const h = harness(path.join(base, 'userData'), {
      fetch: async (url, init) => {
        h.calls.fetch.push({ url, init })
        if (init?.method === 'POST' || init?.method === 'PUT') return new Response('', { status })
        return new Response(body, { status })
      },
    })
    const workspaceId = await h.bind(root, { ignore: ['*.log'] })

    const scan = await h.ws.scan({ workspaceId })
    assert.deepEqual(scan.files.map(f => f.path).sort(), ['docs/plan.md', 'image.png'], '排除规则生效、二进制也纳入')
    assert.equal(scan.files.find(f => f.path === 'docs/plan.md').sha256, sha('计划\n'))
    const hashes = path.join(base, 'userData', 'appshell-workspaces', 'hashes', `${workspaceId}.json`)
    const cache = JSON.parse(await fsp.readFile(hashes, 'utf8'))
    cache['docs/plan.md'].sha256 = 'f'.repeat(64)
    await fsp.writeFile(hashes, JSON.stringify(cache))
    assert.equal((await h.ws.scan({ workspaceId })).files.find(f => f.path === 'docs/plan.md').sha256, 'f'.repeat(64), '大小与修改时间没变就复用摘要')

    await fsp.writeFile(path.join(root, 'up.md'), '上传')
    const upload = payload => h.ws.upload({ workspaceId, path: 'up.md', sha256: sha('上传'), url: 'https://bucket.example.com/', method: 'POST', formFields: { key: 'pending/x', policy: 'p' }, ...payload })
    assert.deepEqual(await upload({}), { ok: true, status: 200 })
    assert.deepEqual([...h.calls.fetch[0].init.body.keys()], ['key', 'policy', 'file'])
    assert.equal(h.calls.fetch[0].init.redirect, 'error', '不跟随重定向，白名单不被绕过')
    status = 403
    assert.deepEqual(await upload({}), { ok: false, status: 403 }, 'HTTP 状态如实回给网页')
    status = 200
    await assert.rejects(upload({ sha256: sha('旧') }), code('conflict'))
    await assert.rejects(upload({ url: 'http://bucket.example.com/' }), code('host_not_allowed'))
    await assert.rejects(upload({ url: 'https://other.example.com/' }), code('host_not_allowed'))
    await assert.rejects(upload({ path: 'run.log', sha256: sha('log') }), code('not_found'))
    await assert.rejects(upload({ method: 'PUT' }), code('invalid_argument'), 'PUT 不带表单')
    assert.deepEqual(await upload({ method: 'PUT', formFields: null, headers: { 'Content-Type': 'text/plain' } }), { ok: true, status: 200 })
    await assert.rejects(upload({ method: 'PUT', formFields: null, headers: { Host: 'x' } }), code('invalid_argument'))

    const download = payload => h.ws.download({ workspaceId, path: 'up.md', url: 'https://bucket.example.com/get', sha256: sha(body), expectSha256: sha('上传'), ...payload })
    assert.deepEqual(await download({}), { sha256: sha('云端内容'), size: Buffer.byteLength('云端内容') })
    assert.equal(h.calls.fetch.at(-1).init.redirect, 'error')
    assert.equal(await fsp.readFile(path.join(root, 'up.md'), 'utf8'), '云端内容')
    await assert.rejects(download({}), code('conflict'), '本地已不是期望的内容')
    await assert.rejects(download({ path: 'new/x.md', sha256: sha('别的') , expectSha256: null }), code('conflict'), '下载内容与摘要不符')
    assert.deepEqual(await download({ path: 'new/x.md', expectSha256: null }), { sha256: sha(body), size: body.length })
    await assert.rejects(download({ path: '.git/HEAD', expectSha256: sha('ref') }), code('not_found'))
    await assert.rejects(download({ path: '../escape.md', expectSha256: null }), code('path_outside'))
    status = 404
    await assert.rejects(download({ path: 'other.md', expectSha256: null }), code('network'))

    assert.deepEqual(await h.ws.getState({ workspaceId }), { state: null })
    await h.ws.setState({ workspaceId, state: { version: 1, baseline: { 'up.md': { versionId: 'v1', sha256: sha('云端内容') } }, lastSyncAt: 1234 } })
    assert.deepEqual((await h.ws.getState({ workspaceId })).state.lastSyncAt, 1234)
    await assert.rejects(h.ws.setState({ workspaceId }), code('invalid_argument'))
    await h.ws.setState({ workspaceId, state: null })
    assert.deepEqual(await h.ws.getState({ workspaceId }), { state: null })
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

// ─── 脚本执行策略 ──────────────────────────────────────────────────

test('工作区脚本：本机确认才能打开；参数原样传递不经 shell；越界 / 排除 / 扩展名不符拒绝；超时、截断、取消', async () => {
  const base = await tempDir('appshell-ws-script-')
  try {
    const root = path.join(base, 'proj')
    await fsp.mkdir(path.join(root, 'tools'), { recursive: true })
    await fsp.writeFile(path.join(root, 'tools', 'args.mjs'), [
      'import path from "node:path"',
      'const args = process.argv.slice(2)',
      'console.log(`cwd=${path.basename(process.cwd())} args=${args.length}:${args.join("|")}`)',
      'console.error("oops")',
      'process.exit(3)',
    ].join('\n'))
    await fsp.writeFile(path.join(root, 'tools', 'slow.mjs'), 'setTimeout(() => {}, 5000)\n')
    await fsp.writeFile(path.join(root, 'tools', 'big.mjs'), 'process.stdout.write("a".repeat(100000))\n')
    await fsp.writeFile(path.join(root, 'tools', 'args.sh'), 'echo "args=$#:$1"\n')
    await fsp.writeFile(path.join(root, 'tools', 'x.log'), 'console.log("hidden")\n')
    await fsp.writeFile(path.join(base, 'outside.mjs'), 'console.log("outside")\n')
    fs.symlinkSync(path.join(base, 'outside.mjs'), path.join(root, 'tools', 'escape.mjs'))
    const h = harness(path.join(base, 'userData'))
    const workspaceId = await h.bind(root, { ignore: ['*.log'] })
    let n = 0
    const run = payload => h.ws.run({ workspaceId, runId: `r${n++}`, interpreter: 'node', script: 'tools/args.mjs', args: [], timeoutMs: 10000, ...payload })

    await assert.rejects(run({}), code('scripts_disabled'), '默认不允许')
    h.answer(false)
    assert.equal((await h.ws.setScriptsAllowed({ workspaceId, allowed: true })).workspace.scriptsAllowed, false, '用户在确认框里拒绝')
    assert.equal(h.calls.confirm.length, 1)
    assert.match(h.calls.confirm[0].message, /proj/)
    await assert.rejects(run({}), code('scripts_disabled'))
    h.answer(true)
    assert.equal((await h.ws.setScriptsAllowed({ workspaceId, allowed: true })).workspace.scriptsAllowed, true)
    assert.equal((await h.ws.setScriptsAllowed({ workspaceId, allowed: true })).workspace.scriptsAllowed, true)
    assert.equal(h.calls.confirm.length, 2, '已经允许时不再弹')

    const out = await run({ args: ['a b', '$HOME;rm -rf /'] })
    assert.deepEqual([out.exitCode, out.timedOut, out.truncated], [3, false, false])
    assert.equal(out.stdout, 'cwd=proj args=2:a b|$HOME;rm -rf /\n')
    assert.equal(out.stderr, 'oops\n')
    if (fs.existsSync('/bin/bash')) {
      assert.equal((await run({ interpreter: 'shell', script: 'tools/args.sh', args: ['x y'] })).stdout, 'args=1:x y\n')
    }

    await assert.rejects(run({ interpreter: 'python' }), code('invalid_argument'), '扩展名与解释器不符')
    await assert.rejects(run({ interpreter: 'ruby' }), code('invalid_argument'))
    await assert.rejects(run({ script: '../outside.mjs' }), code('path_outside'))
    await assert.rejects(run({ script: 'tools/escape.mjs' }), code('path_outside'))
    await assert.rejects(run({ script: 'tools/x.log' }), code('not_found'))
    await assert.rejects(run({ script: 'tools/missing.mjs' }), code('not_found'))
    await assert.rejects(run({ args: ['a\0b'] }), code('invalid_argument'))
    await assert.rejects(run({ args: Array.from({ length: 65 }, () => 'x') }), code('invalid_argument'))
    await assert.rejects(run({ timeoutMs: 0 }), code('invalid_argument'))
    await assert.rejects(run({ timeoutMs: LIMITS.maxTimeoutMs + 1 }), code('invalid_argument'))
    await assert.rejects(run({ runId: 'bad id' }), code('invalid_argument'))

    const slow = await run({ script: 'tools/slow.mjs', timeoutMs: 500 })
    assert.equal(slow.timedOut, true)
    assert.ok(slow.durationMs < 4500)
    const big = await run({ script: 'tools/big.mjs' })
    assert.equal(big.truncated, true)
    assert.equal(big.stdout.length, LIMITS.scriptOutputMaxBytes)

    const running = h.ws.run({ workspaceId, runId: 'c2', interpreter: 'node', script: 'tools/slow.mjs', args: [], timeoutMs: 30000 })
    await new Promise(resolve => setTimeout(resolve, 200))
    await assert.rejects(h.ws.run({ workspaceId, runId: 'c2', interpreter: 'node', script: 'tools/slow.mjs', args: [], timeoutMs: 30000 }), code('invalid_argument'), 'runId 不能重复')
    assert.deepEqual(await h.ws.cancel({ runId: 'c2' }), { cancelled: true })
    await assert.rejects(running, code('cancelled'))
    assert.deepEqual(await h.ws.cancel({ runId: 'c2' }), { cancelled: false })

    const revoked = h.ws.run({ workspaceId, runId: 'c3', interpreter: 'node', script: 'tools/slow.mjs', args: [], timeoutMs: 30000 })
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal((await h.ws.setScriptsAllowed({ workspaceId, allowed: false })).workspace.scriptsAllowed, false, '关闭不需要确认')
    await assert.rejects(revoked, code('cancelled'), '关闭时终止正在运行的脚本')
    await assert.rejects(run({}), code('scripts_disabled'))
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

// ─── 旧外壳记录迁移 ────────────────────────────────────────────────

test('工作区：首次启用时迁移旧外壳的绑定、设备标识与同步状态；只迁一次，旧文件保留', async () => {
  const base = await tempDir('appshell-ws-legacy-')
  try {
    const root = path.join(base, 'proj')
    await fsp.mkdir(root)
    await fsp.writeFile(path.join(root, 'a.md'), 'a')
    const userData = path.join(base, 'userData')
    const deviceId = crypto.randomUUID()
    await fsp.mkdir(path.join(userData, 'projects'), { recursive: true })
    await fsp.mkdir(path.join(userData, 'project-sync'), { recursive: true })
    await fsp.writeFile(path.join(userData, 'projects', 'device.json'), JSON.stringify({ deviceId }))
    await fsp.writeFile(path.join(userData, 'projects', 'bindings.json'), JSON.stringify({
      version: 1,
      bindings: {
        p1: { root, ignoreRules: ['*.tmp', ''], boundAt: 42, scriptsAllowed: true },
        'bad/tag': { root, ignoreRules: [] },
        p2: { root: 'relative/path' },
      },
    }))
    const state = { version: 1, baseline: { 'a.md': { versionId: 'v1', sha256: sha('a') } }, hashes: {}, lastSyncAt: 99 }
    await fsp.writeFile(path.join(userData, 'project-sync', 'p1.json'), JSON.stringify(state))
    const legacyImport = { grantsFile: 'projects/bindings.json', identityFile: 'projects/device.json', stateFile: 'project-sync/{tag}.json' }
    const config = { allowedHosts: ['example.com'], defaultIgnore: [], legacyImport }
    const h = harness(userData, { config })
    const { workspaces } = await h.ws.list()
    assert.equal(workspaces.length, 1, '不合法的 tag 与相对路径跳过')
    assert.deepEqual(workspaces[0], { workspaceId: workspaces[0].workspaceId, name: 'proj', tag: 'p1', ignore: ['*.tmp'], scriptsAllowed: true, createdAt: 42 })
    assert.equal((await h.ws.identity()).deviceId, deviceId, '设备标识沿用，后端登记不变')
    assert.deepEqual((await h.ws.getState({ workspaceId: workspaces[0].workspaceId })).state, state)
    assert.equal((await h.ws.run({ workspaceId: workspaces[0].workspaceId, runId: 'x', interpreter: 'node', script: 'missing.mjs', args: [], timeoutMs: 1000 }).catch(e => e)).message.startsWith('[not_found]'), true, '迁移的脚本许可仍有效')
    assert.ok(fs.existsSync(path.join(userData, 'projects', 'bindings.json')), '旧文件保留')

    await h.ws.release({ workspaceId: workspaces[0].workspaceId })
    assert.deepEqual((await harness(userData, { config }).ws.list()).workspaces, [], '已有新记录时不再重复迁移')
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

// ─── 配置 ─────────────────────────────────────────────────────

test('配置：workspace 开了必填 allowedHosts / defaultIgnore / legacyImport，没开写 null；textExtract 依赖 workspace', () => {
  const example = () => JSON.parse(fs.readFileSync(path.join(repo, 'examples/demo/appshell.config.json'), 'utf8'))
  const missing = example(); delete missing.workspace
  assert.throws(() => parseConfig(missing, '/repo'), /\(root\)\.workspace: 缺失/, '旧配置必须显式写 null')
  const stray = example(); stray.workspace = { allowedHosts: ['x.com'], defaultIgnore: [], legacyImport: null }
  assert.throws(() => parseConfig(stray, '/repo'), /workspace: 未启用 workspace 能力时必须写 null/)
  const block = { allowedHosts: ['aliyuncs.com'], defaultIgnore: ['.git/', '*.env'], legacyImport: null }
  const on = example(); on.capabilities.push('workspace', 'textExtract'); on.workspace = block
  const config = parseConfig(on, '/repo')
  assert.deepEqual(config.workspace, block)
  const shell = desktopShellJson(config, environment(config, 'test'), { debug: false })
  assert.deepEqual(shell.workspace, block)
  assert.ok(shell.capabilities.includes('workspace') && shell.capabilities.includes('textExtract'))
  assert.ok(DESKTOP_CAPABILITIES.includes('workspace') && DESKTOP_CAPABILITIES.includes('textExtract'))
  const offShell = desktopShellJson(parseConfig(example(), '/repo'), environment(parseConfig(example(), '/repo'), 'test'), { debug: false })
  assert.equal(offShell.workspace, null)

  const cases = [
    [c => { c.workspace = null }, /workspace: 必须是对象/],
    [c => { delete c.workspace.legacyImport }, /workspace\.legacyImport: 缺失/],
    [c => { c.workspace.allowedHosts = [] }, /至少一个域名/],
    [c => { c.workspace.allowedHosts = ['https://x.com'] }, /域名/],
    [c => { c.workspace.allowedHosts = ['*.x.com'] }, /域名/],
    [c => { c.workspace.defaultIgnore = null }, /defaultIgnore: 必须是数组/],
    [c => { c.workspace.defaultIgnore = ['# comment'] }, /gitignore/],
    [c => { c.workspace.legacyImport = { grantsFile: '../x.json', identityFile: null, stateFile: null } }, /相对路径/],
    [c => { c.workspace.legacyImport = { grantsFile: 'a.json', identityFile: null } }, /stateFile: 缺失/],
    [c => { c.workspace.legacyImport = { grantsFile: 'a.json', identityFile: null, stateFile: 'sync/state.json' } }, /\{tag\}/],
    [c => { c.capabilities = c.capabilities.filter(name => name !== 'workspace') }, /textExtract 时必须同时启用 workspace/],
  ]
  for (const [mutate, error] of cases) {
    const raw = structuredClone(on)
    mutate(raw)
    assert.throws(() => parseConfig(raw, '/repo'), error, String(error))
  }
  const legacy = structuredClone(on)
  legacy.workspace.legacyImport = { grantsFile: 'projects/bindings.json', identityFile: 'projects/device.json', stateFile: 'project-sync/{tag}.json' }
  assert.doesNotThrow(() => parseConfig(legacy, '/repo'))
})
