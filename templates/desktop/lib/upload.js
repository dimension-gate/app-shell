'use strict'
// 后台上传（主进程）：与 iOS / Android 同名同语义。窗口关了也继续（应用没退出就行）；
// 退出时没传完的任务留在记录里，下次启动接着传。4xx 不重试，交回业务重新签名。

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const crypto = require('node:crypto')

const ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_INLINE_BYTES = 10 * 1024 * 1024
const MAX_ATTEMPTS = 8
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled'])
// 这些错误重试也不会变好：坏 URL、非法请求头、源文件消失、权限不足。
const PERMANENT = new Set(['ERR_INVALID_URL', 'ERR_INVALID_CHAR', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE',
  'ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR'])
const IDLE_TIMEOUT_MS = 10 * 60_000

function retryable(status) {
  return status === 408 || status === 429 || status >= 500
}

/** 正式包只收 https；Debug 包额外允许本机回环 http，便于对着本机测试服务联调。 */
function allowedUrl(raw, debug) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol === 'https:') return true
  return debug && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && url.port !== ''
}

function validHeaderName(name) {
  return /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(name) && !['content-length', 'host'].includes(name.toLowerCase())
}

/** 只允许外壳自己的录音目录里的文件：页面不能借上传把数据目录里的其他文件（Cookie、IndexedDB）带出去。 */
function resolveSource(file, allowedRoots) {
  const roots = Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots]
  const resolved = fs.realpathSync(path.resolve(file))
  const inside = roots.some(root => {
    if (typeof root !== 'string' || !fs.existsSync(root)) return false
    return resolved.startsWith(fs.realpathSync(root) + path.sep)
  })
  if (!inside) throw new Error('file must be inside the app data directory')
  if (!fs.statSync(resolved).isFile()) throw new Error('file not found')
  return resolved
}

/** multipart/form-data（如 OSS / S3 PostObject）：表单字段在前、文件段在最后，长度精确（签名策略不收 chunked）。 */
function parseMultipart(raw) {
  if (raw === undefined) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('multipart must be an object')
  const { fields, fileField, filename, contentType } = raw
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('multipart.fields must be an object of strings')
  const out = {}
  for (const [name, value] of Object.entries(fields)) {
    if (!name || typeof value !== 'string') throw new Error('multipart.fields must be an object of strings')
    out[name] = value
  }
  if (typeof fileField !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(fileField)) throw new Error('multipart.fileField is required')
  if (Object.keys(out).some(name => name.toLowerCase() === fileField.toLowerCase())) throw new Error('multipart.fields must not contain the file field')
  if (typeof filename !== 'string' || !filename.trim()) throw new Error('multipart.filename is required')
  if (typeof contentType !== 'string' || !contentType.trim() || /[\r\n]/.test(contentType)) throw new Error('multipart.contentType is required')
  return { fields: out, fileField, filename: cleanFilename(filename), contentType }
}

/** 浏览器的做法：引号和换行走百分号编码，其余按 UTF-8 原样发。 */
function escapeQuoted(value) {
  return String(value).replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

function cleanFilename(value) {
  const base = [...path.basename(String(value).trim())]
    .filter(character => {
      const code = character.codePointAt(0) ?? 0
      return code > 0x1f && code !== 0x7f && character !== '/' && character !== '\\'
    })
    .join('')
    .trim()
  return base.slice(0, 180) || 'upload.bin'
}

function multipartParts(multipart, boundary) {
  const parts = Object.entries(multipart.fields).map(([name, value]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${escapeQuoted(name)}"\r\n\r\n${value}\r\n`)
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${escapeQuoted(multipart.fileField)}"; filename="${escapeQuoted(multipart.filename)}"\r\n`
    + `Content-Type: ${multipart.contentType}\r\n\r\n`)
  return { head: Buffer.from(parts.join(''), 'utf8'), tail: Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8') }
}

function createUploader({ root, allowedRoots, debug, guard, emit, resolveRecording = null }) {
  const timers = new Map()
  const running = new Map()

  const recordFile = id => path.join(root, `${id}.json`)

  async function save(record) {
    const tmp = `${recordFile(record.id)}.tmp`
    await fsp.writeFile(tmp, JSON.stringify(record))
    await fsp.rename(tmp, recordFile(record.id))
  }

  async function load(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('unknown upload')
    try {
      return JSON.parse(await fsp.readFile(recordFile(id), 'utf8'))
    } catch {
      throw new Error('unknown upload')
    }
  }

  // 给页面的视图：不回显签名 URL、请求头、表单字段和本地路径。
  function view(record) {
    const { url, headers, source, staged, multipart, expectSize, ...rest } = record
    return rest
  }

  async function update(record, changes) {
    Object.assign(record, changes)
    if (TERMINAL.has(record.state)) record.finishedAt = new Date().toISOString()
    await save(record)
    emit('state', view(record))
  }

  function attempt(record) {
    return new Promise(resolve => {
      let total
      let boundary
      let parts
      let request
      try {
        const url = new URL(record.url)
        total = fs.statSync(record.source).size
        // 本地录音：入队时校验过大小，传的时候变了说明文件被动过，不发一个与签名不符的请求。
        if (record.expectSize !== undefined && total !== record.expectSize) {
          resolve({ error: Object.assign(new Error('the file changed after it was queued'), { code: 'ECHANGED' }) })
          return
        }
        boundary = `----AppShellFormBoundary${crypto.randomBytes(16).toString('hex')}`
        parts = record.multipart ? multipartParts(record.multipart, boundary) : null
        const headers = parts
          ? { ...record.headers, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': parts.head.length + total + parts.tail.length }
          : { ...record.headers, 'content-length': total }
        const client = url.protocol === 'https:' ? https : http
        request = client.request(url, { method: record.method, headers }, response => {
          response.resume()
          response.on('end', () => {
            const headers = {}
            for (const [name, value] of Object.entries(response.headers)) {
              if (name === 'etag' || name.startsWith('x-')) headers[name] = Array.isArray(value) ? value[0] : value
            }
            resolve({ status: response.statusCode, headers })
          })
        })
      } catch (error) {
        // 坏记录（非法 URL、请求头等）：只让这一次失败，不能把同步异常变成未处理的 rejection。
        resolve({ error })
        return
      }
      running.set(record.id, request)
      request.on('error', error => resolve({ error }))
      // 连接上 10 分钟没有任何进展（写不出去、也等不到响应）：放弃这一次，按暂时性错误处理。
      request.setTimeout(IDLE_TIMEOUT_MS, () => request.destroy(Object.assign(new Error('upload stalled'), { code: 'ETIMEDOUT' })))
      let sent = 0
      let last = 0
      const input = fs.createReadStream(record.source)
      input.on('data', chunk => {
        sent += chunk.length
        const now = Date.now()
        if (now - last > 250 || sent === total) {
          last = now
          emit('progress', { id: record.id, sent, total })
        }
      })
      input.on('error', error => {
        request.destroy(error)
      })
      if (parts) {
        request.write(parts.head)
        input.pipe(request, { end: false })
        input.on('end', () => request.end(parts.tail))
      } else {
        input.pipe(request)
      }
    }).finally(() => running.delete(record.id))
  }

  async function run(id) {
    timers.delete(id)
    let record
    try {
      record = await load(id)
    } catch {
      return
    }
    if (TERMINAL.has(record.state) || running.has(id)) return
    if (!fs.existsSync(record.source)) {
      await update(record, { state: 'failed', error: 'source file missing' })
      return
    }
    await update(record, { state: 'running', error: undefined })
    let result
    try {
      result = await attempt(record)
    } catch (error) {
      result = { error }
    }
    record = await load(id)
    if (record.state === 'cancelled') return
    record.attempts += 1
    if (result.status >= 200 && result.status < 300) {
      await update(record, { state: 'succeeded', status: result.status, sent: record.total, responseHeaders: result.headers })
      return
    }
    const transient = (result.error !== undefined && result.error.code !== 'ECHANGED' && !PERMANENT.has(result.error.code)) || retryable(result.status)
    const error = result.error ? `${result.error.code || 'Error'}: ${result.error.message}` : `HTTP ${result.status}`
    if (transient && record.attempts < (record.maxAttempts ?? MAX_ATTEMPTS)) {
      await update(record, { state: 'queued', status: result.status, error })
      // 退避：30 秒起，每次翻倍，最多 30 分钟。
      schedule(id, Math.min(30_000 * 2 ** (record.attempts - 1), 1_800_000))
    } else {
      await update(record, { state: 'failed', status: result.status, error })
    }
  }

  function schedule(id, delay) {
    clearTimeout(timers.get(id))
    timers.set(id, setTimeout(() => void run(id), delay))
  }

  guard.handle('appshell:upload:enqueue', async options => {
    const id = options.id ?? crypto.randomUUID()
    if (!ID.test(id)) throw new Error('id must match [A-Za-z0-9_-]{1,64}')
    if (!allowedUrl(options.url, debug)) throw new Error('url must be https (debug builds may also use http://127.0.0.1)')
    if (!['PUT', 'POST'].includes(options.method)) throw new Error('method must be PUT or POST')
    const multipart = parseMultipart(options.multipart)
    if (multipart && options.method !== 'POST') throw new Error('multipart uploads must use POST')
    let maxAttempts
    if (options.maxAttempts !== undefined) {
      if (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1 || options.maxAttempts > MAX_ATTEMPTS) {
        throw new Error(`maxAttempts must be 1..${MAX_ATTEMPTS}`)
      }
      maxAttempts = options.maxAttempts
    }
    const headers = {}
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (!validHeaderName(name) || typeof value !== 'string' || /[\r\n\0]/.test(value) || /[^\t\x20-\x7e\x80-\xff]/.test(value)) {
        throw new Error(`invalid header ${name}`)
      }
      headers[name] = value
    }
    const hasContentType = Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'content-type' && value)
    if (multipart && hasContentType) throw new Error('multipart uploads set their own Content-Type; put the file type in multipart.contentType')
    if (!multipart && !hasContentType) {
      throw new Error('headers must include Content-Type (signed URLs usually sign it; platforms default differently)')
    }
    if (fs.existsSync(recordFile(id))) throw new Error(`upload ${id} already exists`)
    const file = options.file ?? {}
    let source
    let staged = false
    let expectSize
    const inline = typeof file.data === 'string' ? Buffer.from(file.data, 'base64')
      : ArrayBuffer.isView(file.data) ? Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength)
        : file.data instanceof ArrayBuffer ? Buffer.from(new Uint8Array(file.data)) : null
    if (inline) {
      if (inline.length > MAX_INLINE_BYTES) throw new Error('inline data is limited to 10 MiB; write a file and pass file.path')
      source = path.join(root, `${id}.bin`)
      await fsp.writeFile(source, inline)
      staged = true
    } else if (typeof file.path === 'string') {
      source = resolveSource(file.path, allowedRoots)
    } else if (typeof file.recordingId === 'string' && resolveRecording) {
      // RecordingLocalFile 里的录音（在用户自选的目录里）：按索引校验过的那个文件，大小钉住。
      const described = await resolveRecording(file.recordingId)
      if (!described) throw new Error('recording not found or changed')
      source = described.filePath
      expectSize = described.size
    } else if (typeof file.pickedPath === 'string') {
      // 只有预加载脚本从页面交来的真实 File 对象解析出路径时才会出现（页面传的同名字段在预加载里被丢掉）。
      source = path.resolve(file.pickedPath)
      if (!fs.statSync(source).isFile()) throw new Error('file not found')
    } else {
      throw new Error(`file must be { path }, { data }${resolveRecording ? ', { recordingId }' : ''} or a File`)
    }
    const record = {
      id, url: options.url, method: options.method, headers, source, staged,
      ...(multipart ? { multipart } : {}), ...(maxAttempts ? { maxAttempts } : {}), ...(expectSize !== undefined ? { expectSize } : {}),
      label: typeof options.label === 'string' ? options.label : '', state: 'queued', sent: 0,
      total: fs.statSync(source).size, attempts: 0, responseHeaders: {}, createdAt: new Date().toISOString(),
    }
    await save(record)
    schedule(id, 0)
    return view(record)
  })

  guard.handle('appshell:upload:get', async ({ id }) => view(await load(id)))

  guard.handle('appshell:upload:list', async () => {
    const records = []
    for (const name of await fsp.readdir(root)) {
      if (!name.endsWith('.json')) continue
      try {
        records.push(view(await load(name.slice(0, -5))))
      } catch {
        // 损坏的记录跳过
      }
    }
    records.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return { uploads: records }
  })

  guard.handle('appshell:upload:cancel', async ({ id }) => {
    const record = await load(id)
    clearTimeout(timers.get(id))
    timers.delete(id)
    running.get(id)?.destroy(new Error('cancelled'))
    if (!TERMINAL.has(record.state)) await update(record, { state: 'cancelled' })
    return view(record)
  })

  guard.handle('appshell:upload:remove', async ({ id }) => {
    const record = await load(id)
    if (!TERMINAL.has(record.state)) throw new Error('cancel the upload before removing it')
    await fsp.rm(recordFile(id), { force: true })
    if (record.staged) await fsp.rm(record.source, { force: true })
    return true
  })

  return {
    /** 启动时把上次没传完的任务接着传。 */
    async resume() {
      await fsp.mkdir(root, { recursive: true })
      for (const name of await fsp.readdir(root)) {
        if (!name.endsWith('.json')) continue
        try {
          const record = await load(name.slice(0, -5))
          if (record.state === 'queued' || record.state === 'running') schedule(record.id, 0)
        } catch {
          // 跳过
        }
      }
    },
    stop() {
      for (const timer of timers.values()) clearTimeout(timer)
      for (const request of running.values()) request.destroy(new Error('app quitting'))
    },
  }
}

module.exports = { createUploader, allowedUrl, retryable, validHeaderName, resolveSource, parseMultipart, multipartParts, cleanFilename }
