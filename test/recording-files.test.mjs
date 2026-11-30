import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createRecordingFiles, createRecordingFilename, parseByteRange, PLAYBACK_PREFIX } = require('../templates/desktop/lib/recordingfiles.js')
const { createUploader, parseMultipart, multipartParts } = require('../templates/desktop/lib/upload.js')
const { createSystemAudio, hasSignal, supportedOs } = require('../templates/desktop/lib/systemaudio.js')

const bytesOf = text => new TextEncoder().encode(text)

function makeFiles(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-recording-files-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const directory = path.join(root, 'Recordings')
  const userDataPath = path.join(root, 'userData')
  const open = () => createRecordingFiles({ userDataPath, defaultDirectory: directory })
  return { files: open(), reopen: open, directory, userDataPath, root }
}

async function save(files, text, metadata = {}, filename = 'a.webm') {
  const began = await files.begin({ filename, mimeType: 'audio/webm', metadata })
  await files.append({ id: began.id, data: bytesOf(text) })
  return (await files.finalizeRecording({ id: began.id })).recording
}

test('RecordingLocalFile 文件名：时间戳定宽、只取扩展名、怪扩展名回落 .webm、随机后缀夹紧', () => {
  const at = new Date(2026, 7, 21, 9, 5, 3)
  assert.equal(createRecordingFilename('a.webm', at, 7), '2026-08-21-09-05-03-0007.webm')
  assert.equal(createRecordingFilename('../../etc/passwd.m4a', at, 1), '2026-08-21-09-05-03-0001.m4a')
  assert.equal(createRecordingFilename('a.中文', at, 1), '2026-08-21-09-05-03-0001.webm')
  assert.equal(createRecordingFilename(undefined, at, 1), '2026-08-21-09-05-03-0001.webm')
  assert.equal(createRecordingFilename(`a.${'x'.repeat(50)}`, at, 1), '2026-08-21-09-05-03-0001.xxxxxxxxxxx')
  assert.match(createRecordingFilename('a.webm', at, 99999), /-9999\.webm$/)
})

test('RecordingLocalFile：边录边写、收尾进索引，metadata 原样保存（与 Demo 1.1.x 索引同一格式）', async t => {
  const { files, reopen, directory, userDataPath } = makeFiles(t)
  const began = await files.begin({ filename: 'x.webm', mimeType: 'audio/webm', metadata: { title: '周会', ownerId: '7' } })
  assert.deepEqual((await files.list()).active.map(item => item.id), [began.id])
  assert.deepEqual(await files.append({ id: began.id, data: bytesOf('first') }), { ok: true })
  // 与 Android 同形的 base64 也收
  await files.append({ id: began.id, data: Buffer.from('second').toString('base64') })
  assert.equal(fs.readFileSync(path.join(directory, `${began.filename}.part`), 'utf8'), 'firstsecond')
  const { recording, path: savedPath } = await files.finalizeRecording({ id: began.id, metadata: { durationSec: 3 } })
  assert.equal(savedPath, path.join(directory, began.filename))
  assert.deepEqual(recording.metadata, { title: '周会', ownerId: '7', durationSec: 3 })
  assert.equal(recording.size, 11)
  assert.match(recording.sha256, /^[a-f0-9]{64}$/)
  // 索引平铺：外壳字段之外的就是 metadata，老版本读得懂
  const index = JSON.parse(fs.readFileSync(path.join(userDataPath, 'recording-storage.json'), 'utf8'))
  assert.equal(index.recordings[0].title, '周会')
  assert.equal(index.recordings[0].filePath, savedPath)
  assert.deepEqual(index.activeRecordings, [])
  // 重复收尾回同一条
  assert.equal((await files.finalizeRecording({ id: began.id })).recording.id, began.id)
  // 重启后照样在
  assert.equal((await reopen().list()).recordings[0].id, began.id)
  // 外壳字段不许从 metadata 改
  await assert.rejects(files.update({ id: began.id, metadata: { filePath: '/etc/passwd' } }), /reserved/)
})

test('RecordingLocalFile：读 Demo 1.1.x 桌面扩展写的索引（自选目录、待传条目、崩溃留下的 .part）', async t => {
  const { reopen, root, userDataPath } = makeFiles(t)
  const chosen = path.join(root, 'Chosen')
  fs.mkdirSync(chosen, { recursive: true })
  fs.mkdirSync(userDataPath, { recursive: true })
  fs.writeFileSync(path.join(chosen, 'old.webm'), 'legacy audio')
  fs.writeFileSync(path.join(chosen, 'live.webm.part'), 'interrupted')
  const legacy = {
    directory: chosen,
    recordings: [{
      id: 'aaaaaaaa-0000-4000-8000-000000000001', filename: 'old.webm', filePath: path.join(chosen, 'old.webm'),
      mimeType: 'audio/webm', size: 12, title: '老录音', occurredAt: '2026-11-01T00:00:00.000Z', idempotencyKey: 'recording:old',
      createdAt: '2026-11-01T00:00:00.000Z', status: 'retryable', autoAttempts: 2, permanentError: false, ownerId: '7',
      uploadCheckpoint: { clientUploadKey: 'k', uploadId: 'u' },
    }],
    activeRecordings: [{
      id: 'aaaaaaaa-0000-4000-8000-000000000002', filename: 'live.webm', filePath: path.join(chosen, 'live.webm'),
      partPath: path.join(chosen, 'live.webm.part'), mimeType: 'audio/webm', title: '崩溃那场', occurredAt: '2026-11-02T00:00:00.000Z',
      idempotencyKey: 'recording:live', createdAt: '2026-11-02T00:00:00.000Z', ownerId: '7', managedMomentId: 99,
    }],
  }
  fs.writeFileSync(path.join(userDataPath, 'recording-storage.json'), JSON.stringify(legacy))
  const files = reopen()
  assert.equal((await files.getSettings()).directory, chosen)
  const { recordings, active } = await files.list()
  assert.deepEqual(active, [])
  assert.deepEqual(recordings.map(item => item.id), legacy.recordings.map(item => item.id).concat(legacy.activeRecordings[0].id))
  assert.deepEqual(recordings[0].metadata.uploadCheckpoint, { clientUploadKey: 'k', uploadId: 'u' })
  assert.equal(recordings[0].metadata.status, 'retryable')
  const recovered = recordings[1]
  assert.equal(recovered.metadata.managedMomentId, 99)
  assert.equal(recovered.metadata.title, '崩溃那场')
  assert.equal(fs.readFileSync(path.join(chosen, 'live.webm'), 'utf8'), 'interrupted')
  assert.ok(!fs.existsSync(path.join(chosen, 'live.webm.part')))
  // 老条目没有 sha256：取用时补上
  const got = (await files.get({ id: legacy.recordings[0].id })).recording
  assert.match(got.sha256, /^[a-f0-9]{64}$/)
  // 保存目录落在安装目录里（很老的默认值）：改回默认目录
  fs.writeFileSync(path.join(userDataPath, 'recording-storage.json'), JSON.stringify({ ...legacy, directory: path.join(root, 'App', 'Recordings') }))
  const moved = createRecordingFiles({ userDataPath, defaultDirectory: path.join(root, 'Recordings'), installDirectory: path.join(root, 'App') })
  assert.equal((await moved.getSettings()).directory, path.join(root, 'Recordings'))
})

test('RecordingLocalFile：写失败回滚且保留这一块，重试不丢不重；sync 与回滚都失败时从原边界重来', async t => {
  const { files, directory } = makeFiles(t)
  const active = await files.begin({ filename: 'a.webm' })
  await files.append({ id: active.id, data: bytesOf('first') })
  const handle = await fsp.open(path.join(directory, `${active.filename}.part`), 'r+')
  const sync = handle.sync.bind(handle)
  let failSync = true
  handle.sync = async () => {
    if (failSync) { failSync = false; throw new Error('disk full') }
    return sync()
  }
  t.mock.method(fsp, 'open', async () => handle, { times: 1 })
  await assert.rejects(files.append({ id: active.id, data: bytesOf('last') }), /disk full/)
  t.mock.restoreAll()
  assert.equal(fs.readFileSync(path.join(directory, `${active.filename}.part`), 'utf8'), 'first')
  const finalized = await files.finalizeRecording({ id: active.id })
  assert.equal(finalized.recording.size, 9)
  assert.equal(fs.readFileSync(path.join(directory, active.filename), 'utf8'), 'firstlast')

  const second = await files.begin({ filename: 'b.webm' })
  await files.append({ id: second.id, data: bytesOf('first') })
  const handle2 = await fsp.open(path.join(directory, `${second.filename}.part`), 'r+')
  const sync2 = handle2.sync.bind(handle2)
  const truncate2 = handle2.truncate.bind(handle2)
  let failSync2 = true
  let failTruncate = true
  handle2.sync = async () => { if (failSync2) { failSync2 = false; throw new Error('sync failed') } return sync2() }
  handle2.truncate = async size => { if (failTruncate) { failTruncate = false; throw new Error('rollback failed') } return truncate2(size) }
  t.mock.method(fsp, 'open', async () => handle2, { times: 1 })
  await assert.rejects(files.append({ id: second.id, data: bytesOf('last') }), /rollback failed/)
  t.mock.restoreAll()
  await files.finalizeRecording({ id: second.id })
  assert.equal(fs.readFileSync(path.join(directory, second.filename), 'utf8'), 'firstlast')
})

test('RecordingLocalFile：索引替换失败（Windows 共享冲突）保留旧索引；只剩 .tmp 时从它恢复；坏索引不被覆盖', async t => {
  const { files, reopen, userDataPath, directory } = makeFiles(t)
  const saved = await save(files, 'complete audio', { ownerId: '7' })
  const indexPath = path.join(userDataPath, 'recording-storage.json')
  const before = fs.readFileSync(indexPath, 'utf8')
  t.mock.method(fsp, 'rename', async () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }) }, { times: 1 })
  await assert.rejects(files.update({ id: saved.id, metadata: { managedMomentId: 310 } }), /locked/)
  t.mock.restoreAll()
  assert.equal(fs.readFileSync(indexPath, 'utf8'), before)
  assert.deepEqual(await files.update({ id: saved.id, metadata: { managedMomentId: 310 } }), { ok: true })

  fs.renameSync(indexPath, `${indexPath}.tmp`)
  assert.equal((await reopen().list()).recordings[0].id, saved.id)

  const active = await files.begin({ filename: 'b.webm' })
  await files.append({ id: active.id, data: bytesOf('audio') })
  fs.writeFileSync(indexPath, '{invalid')
  await assert.rejects(reopen().begin({}))
  assert.equal(fs.readFileSync(indexPath, 'utf8'), '{invalid')
  assert.equal(fs.readFileSync(path.join(directory, `${active.filename}.part`), 'utf8'), 'audio')
})

test('RecordingLocalFile：收尾前已 rename 但索引未提交，重启后认回；本进程正在录的不被当成崩溃恢复', async t => {
  const { files, reopen, directory } = makeFiles(t)
  const active = await files.begin({ filename: 'a.webm', metadata: { idempotencyKey: 'k1' } })
  await files.append({ id: active.id, data: bytesOf('complete audio') })
  fs.renameSync(path.join(directory, `${active.filename}.part`), path.join(directory, active.filename))
  const [recovered] = (await reopen().list()).recordings
  assert.equal(recovered.id, active.id)
  assert.equal(recovered.metadata.idempotencyKey, 'k1')

  const { files: other, directory: otherDir } = makeFiles(t)
  const live = await other.begin({ filename: 'a.webm' })
  await other.append({ id: live.id, data: bytesOf('first') })
  assert.deepEqual((await other.list()).recordings, [])
  await other.append({ id: live.id, data: bytesOf('second') })
  await other.finalizeRecording({ id: live.id })
  assert.equal(fs.readFileSync(path.join(otherDir, live.filename), 'utf8'), 'firstsecond')
  void files
})

test('RecordingLocalFile：并发保存不丢索引；收尾与 update 并发时以最新 metadata 为底', async t => {
  const { files } = makeFiles(t)
  const saved = await Promise.all([save(files, '第一条', {}, 'a.webm'), save(files, '第二条', {}, 'b.webm')])
  assert.deepEqual(new Set((await files.list()).recordings.map(item => item.id)), new Set(saved.map(item => item.id)))

  const active = await files.begin({ filename: 'c.webm' })
  await files.append({ id: active.id, data: bytesOf('会议录音内容') })
  const [bound, finalized] = await Promise.all([
    files.update({ id: active.id, metadata: { managedMomentId: 42 } }),
    files.finalizeRecording({ id: active.id }),
  ])
  assert.deepEqual(bound, { ok: true })
  assert.equal(finalized.recording.metadata.managedMomentId, 42)
  // null 删除键
  await files.update({ id: active.id, metadata: { managedMomentId: null } })
  assert.ok(!('managedMomentId' in (await files.get({ id: active.id })).recording.metadata))
})

test('RecordingLocalFile：改名后按指纹认回；挪进子目录、内容被换、已被别的条目占着的都不认', async t => {
  const { files, directory } = makeFiles(t)
  const saved = await save(files, '会议录音内容')
  fs.renameSync(path.join(directory, saved.filename), path.join(directory, '老板骂人.webm'))
  assert.equal((await files.describe(saved.id)).filePath, path.join(directory, '老板骂人.webm'))
  assert.deepEqual((await files.list()).recordings.map(item => item.filename), ['老板骂人.webm'])

  const moved = await save(files, '另一段内容')
  fs.mkdirSync(path.join(directory, 'archive'))
  fs.renameSync(path.join(directory, moved.filename), path.join(directory, 'archive', 'x.webm'))
  assert.equal(await files.describe(moved.id), null)

  const swapped = await save(files, 'AAAA')
  fs.writeFileSync(path.join(directory, swapped.filename), 'BBBB')
  assert.equal(await files.describe(swapped.id), null)
  assert.equal((await files.get({ id: swapped.id })).recording, null)

  const first = await save(files, '一模一样', {}, 'a.webm')
  const second = await save(files, '一模一样', {}, 'b.webm')
  fs.rmSync(path.join(directory, first.filename))
  assert.equal(await files.describe(first.id), null)
  assert.notEqual(await files.describe(second.id), null)

  // 删除只删索引里那条路径，不走指纹找回
  assert.deepEqual(await files.remove({ id: first.id }), { ok: true })
  assert.ok(fs.existsSync(path.join(directory, second.filename)))
  assert.deepEqual(await files.remove({ id: first.id }), { ok: false })
})

test('RecordingLocalFile：空录音收尾删文件回 null；discard 删 .part；read 回字节', async t => {
  const { files, directory } = makeFiles(t)
  const empty = await files.begin({ filename: 'a.webm' })
  assert.deepEqual(await files.finalizeRecording({ id: empty.id }), { recording: null, path: null })
  assert.ok(!fs.existsSync(path.join(directory, `${empty.filename}.part`)))
  const dropped = await files.begin({ filename: 'b.webm' })
  await files.append({ id: dropped.id, data: bytesOf('x') })
  assert.deepEqual(await files.discard({ id: dropped.id }), { ok: true })
  assert.ok(!fs.existsSync(path.join(directory, `${dropped.filename}.part`)))
  assert.deepEqual((await files.list()).active, [])
  const saved = await save(files, 'local audio')
  const read = await files.read({ id: saved.id })
  assert.equal(Buffer.from(read.data).toString('utf8'), 'local audio')
  assert.deepEqual(await files.append({ id: saved.id, data: bytesOf('late') }), { ok: false })
})

test('RecordingLocalFile 回放：本地站点同源端点，支持 Range / HEAD / 416，未知或被改过的 404', async t => {
  const { files, directory } = makeFiles(t)
  const saved = await save(files, '0123456789')
  const { url } = await files.playbackUrl({ id: saved.id })
  assert.equal(url, `${PLAYBACK_PREFIX}${saved.id}`)
  const server = http.createServer((req, res) => { if (!files.serve(req, res)) res.writeHead(418).end() })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const full = await fetch(base + url)
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  assert.equal(full.headers.get('content-type'), 'audio/webm')
  assert.equal(await full.text(), '0123456789')
  const ranged = await fetch(base + url, { headers: { range: 'bytes=2-4' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await ranged.text(), '234')
  assert.equal((await fetch(base + url, { headers: { range: 'bytes=20-' } })).status, 416)
  assert.equal((await fetch(base + url, { method: 'HEAD' })).headers.get('content-length'), '10')
  assert.equal((await fetch(`${base}${PLAYBACK_PREFIX}nope`)).status, 404)
  assert.equal((await fetch(`${base}/other`)).status, 418)
  fs.writeFileSync(path.join(directory, saved.filename), '9876543210')
  assert.equal((await fetch(base + url)).status, 404)
  assert.deepEqual(await files.playbackUrl({ id: saved.id }), { url: null })
})

test('Range 解析：后缀、截尾、416 情形', () => {
  assert.equal(parseByteRange(null, 10), null)
  assert.deepEqual(parseByteRange('bytes=0-4', 10), { start: 0, end: 4 })
  assert.deepEqual(parseByteRange('bytes=5-', 10), { start: 5, end: 9 })
  assert.deepEqual(parseByteRange('bytes=5-100', 10), { start: 5, end: 9 })
  assert.deepEqual(parseByteRange('bytes=-3', 10), { start: 7, end: 9 })
  assert.deepEqual(parseByteRange('bytes=-30', 10), { start: 0, end: 9 })
  for (const bad of ['bytes=10-', 'bytes=5-2', 'bytes=-0', 'bytes=-', 'items=0-1', 'bytes=0-1,3-4']) assert.equal(parseByteRange(bad, 10), false, bad)
  assert.equal(parseByteRange('bytes=0-0', 0), false)
})

test('后台上传 multipart：字段在前、文件段用给定类型、长度精确；本地录音按索引校验；maxAttempts:1 失败不重试', async t => {
  const { files, root } = makeFiles(t)
  const saved = await save(files, 'recording bytes')
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(received.length === 1 ? 204 : 403).end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const handlers = {}
  const events = []
  const uploader = createUploader({
    root: path.join(root, 'uploads'), allowedRoots: [root], debug: true,
    guard: { handle: (channel, handler) => { handlers[channel] = handler } },
    emit: (event, data) => events.push({ event, data }),
    resolveRecording: id => files.describe(id),
  })
  await uploader.resume()
  const url = `http://127.0.0.1:${server.address().port}/bucket`
  const multipart = { fields: { key: 'a/b', policy: 'p', 'Content-Type': 'audio/webm' }, fileField: 'file', filename: '会议"1".webm', contentType: 'audio/webm' }
  const record = await handlers['appshell:upload:enqueue']({ id: 'u1', url, method: 'POST', file: { recordingId: saved.id }, multipart, maxAttempts: 1 })
  assert.ok(!('multipart' in record) && !('url' in record) && !('source' in record))
  const terminal = async id => {
    for (let i = 0; i < 200; i++) {
      const state = await handlers['appshell:upload:get']({ id })
      if (['succeeded', 'failed', 'cancelled'].includes(state.state)) return state
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('upload did not finish')
  }
  assert.equal((await terminal('u1')).state, 'succeeded')
  const [first] = received
  const boundary = /boundary=(.+)$/.exec(first.headers['content-type'])[1]
  assert.equal(Number(first.headers['content-length']), Buffer.byteLength(first.body))
  assert.equal(first.body.indexOf('name="key"') < first.body.indexOf('name="file"'), true)
  assert.match(first.body, /name="file"; filename="会议%221%22\.webm"\r\nContent-Type: audio\/webm\r\n\r\nrecording bytes\r\n/)
  assert.ok(first.body.endsWith(`--${boundary}--\r\n`))

  const failed = await handlers['appshell:upload:enqueue']({ id: 'u2', url, method: 'POST', file: { recordingId: saved.id }, multipart, maxAttempts: 1 })
  assert.equal(failed.state, 'queued')
  const done = await terminal('u2')
  assert.equal(done.state, 'failed')
  assert.equal(done.status, 403)
  assert.equal(done.attempts, 1)

  await assert.rejects(handlers['appshell:upload:enqueue']({ id: 'u3', url, method: 'POST', file: { recordingId: 'missing' }, multipart }), /recording not found/)
  await assert.rejects(handlers['appshell:upload:enqueue']({ id: 'u4', url, method: 'POST', file: { recordingId: saved.id }, multipart, headers: { 'Content-Type': 'x' } }), /set their own Content-Type/)
  await assert.rejects(handlers['appshell:upload:enqueue']({ id: 'u5', url, method: 'POST', file: { recordingId: saved.id }, multipart, maxAttempts: 9 }), /maxAttempts/)
  // 页面直接传数据目录外的路径仍然被拒
  await assert.rejects(handlers['appshell:upload:enqueue']({ id: 'u6', url, method: 'PUT', file: { path: '/etc/hosts' }, headers: { 'Content-Type': 'text/plain' } }), /inside the app data directory/)
  uploader.stop()
})

test('multipart 参数：文件字段名不能出现在表单字段里、类型不许带换行', () => {
  const base = { fields: { key: 'k' }, fileField: 'file', filename: 'a.webm', contentType: 'audio/webm' }
  assert.deepEqual(parseMultipart(base), base)
  assert.equal(parseMultipart(undefined), null)
  assert.throws(() => parseMultipart({ ...base, fields: { FILE: 'x' } }), /must not contain the file field/)
  assert.throws(() => parseMultipart({ ...base, contentType: 'audio/webm\r\nX: y' }), /contentType/)
  assert.throws(() => parseMultipart({ ...base, fields: { key: 1 } }), /strings/)
  assert.equal(parseMultipart({ ...base, filename: '../../a\\b.webm' }).filename, 'a\\b.webm'.replace('\\', ''))
  const { head, tail } = multipartParts(base, 'B')
  assert.equal(head.toString(), '--B\r\nContent-Disposition: form-data; name="key"\r\n\r\nk\r\n--B\r\nContent-Disposition: form-data; name="file"; filename="a.webm"\r\nContent-Type: audio/webm\r\n\r\n')
  assert.equal(tail.toString(), '\r\n--B--\r\n')
})

test('SystemAudio：与 Android 同形的事件；10 秒全静音只报一次 silent；进程退出报 failed；新的 start 接替旧会话', async () => {
  assert.equal(hasSignal(Buffer.alloc(8)), false)
  assert.equal(hasSignal(Buffer.from([0, 0, 1, 0])), true)
  assert.equal(supportedOs('darwin', '23.2.0'), true)
  assert.equal(supportedOs('darwin', '23.1.0'), false)
  assert.equal(supportedOs('win32', '10.0.0'), false)

  const { EventEmitter } = await import('node:events')
  const children = []
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.exitCode = null
    child.signalCode = null
    child.args = args
    child.kill = signal => { child.signalCode = signal; child.emit('exit', null, signal) }
    children.push(child)
    return child
  }
  const sent = []
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: (channel, payload) => sent.push(payload) })
  const audio = createSystemAudio({ binaryPath: '/bin/audiotee', spawnImpl, log: () => {} })
  const handlers = {}
  audio.register({ handle: (channel, handler) => { handlers[channel] = handler } })
  const isMac = supportedOs()
  const started = await handlers['appshell:systemAudio:start']({ sessionId: 's1' }, { sender })
  if (!isMac) {
    assert.deepEqual(started, { started: false, reason: 'unsupported' })
    return
  }
  assert.deepEqual(started, { started: true })
  assert.deepEqual(children[0].args, ['--sample-rate', '16000', '--chunk-duration', '0.1'])
  const silence = Buffer.alloc(3200) // 100 ms
  for (let i = 0; i < 101; i++) children[0].stdout.emit('data', silence)
  const errors = sent.filter(item => item.event === 'error')
  assert.deepEqual(errors, [{ event: 'error', data: { sessionId: 's1', reason: 'silent' } }])
  const data = sent.find(item => item.event === 'data')
  assert.deepEqual(Object.keys(data.data), ['sessionId', 'pcm', 'sequence'])
  assert.equal(Buffer.from(data.data.pcm, 'base64').length, 3200)
  assert.equal(data.data.sequence, 1)

  // 新的 start 接替：旧进程被停，旧会话不再报错
  assert.deepEqual(await handlers['appshell:systemAudio:start']({ sessionId: 's2' }, { sender }), { started: true })
  assert.equal(children[0].signalCode, 'SIGTERM')
  children[1].exitCode = 1
  children[1].emit('exit', 1, null)
  assert.deepEqual(sent.at(-1), { event: 'error', data: { sessionId: 's2', reason: 'failed' } })
  await assert.rejects(handlers['appshell:systemAudio:start']({ sessionId: '../x' }, { sender }), /sessionId/)
})

test('RecordingLocalFile IPC：选目录（取消回原设置、选中即生效）、本进程正在录的才算 hasActive、id 校验', async t => {
  const { registerRecordingFiles } = require('../templates/desktop/lib/recordingfiles.js')
  const { files, root, directory } = makeFiles(t)
  const handlers = {}
  let next = { canceled: true, filePaths: [] }
  const dialogCalls = []
  const ipc = registerRecordingFiles({
    guard: { handle: (channel, handler) => { handlers[channel] = handler } },
    files,
    dialog: { showOpenDialog: async (...args) => { dialogCalls.push(args); return next } },
    windowOf: () => null,
  })
  const call = (name, payload = {}) => handlers[`appshell:recordingFiles:${name}`](payload, { sender: {} })
  assert.deepEqual(await call('chooseDirectory', { title: '录音保存位置' }), { directory, defaultDirectory: directory, changed: false })
  assert.equal(dialogCalls[0][0].title, '录音保存位置')
  assert.equal(dialogCalls[0][0].defaultPath, directory)
  const chosen = path.join(root, 'Chosen')
  next = { canceled: false, filePaths: [chosen] }
  assert.deepEqual(await call('chooseDirectory'), { directory: chosen, defaultDirectory: directory, changed: true })
  assert.ok(fs.statSync(chosen).isDirectory())

  assert.equal(ipc.hasActive(), false)
  const began = await call('begin', { filename: 'a.webm', mimeType: 'audio/webm', metadata: { title: 't' } })
  assert.ok(began.filename.endsWith('.webm') && fs.existsSync(path.join(chosen, `${began.filename}.part`)))
  assert.equal(ipc.hasActive(), true)
  await call('append', { id: began.id, data: bytesOf('abc') })
  const { recording } = await call('finalize', { id: began.id })
  assert.equal(recording.size, 3)
  assert.equal(ipc.hasActive(), false)
  await assert.rejects(call('get', { id: '../../etc/passwd' }), /invalid id/)
  await assert.rejects(call('begin', { metadata: { partPath: '/tmp/x' } }), /reserved/)
  assert.equal(ipc.hasActive(), false)
})
