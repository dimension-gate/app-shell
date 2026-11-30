'use strict'
// RecordingLocalFile（桌面）：录音原件边录边写到用户看得见、可自选的目录，带索引、崩溃恢复与本机回放。
//
// 与 Android 的 RecordingLocalFile 同名，begin / append / finalizeRecording / discard 语义一致；桌面另有目录设置、
// 索引查询、按条目更新元数据、回放地址等方法（手机端没有这些就不暴露）。业务字段（标题、归属账号、上传状态……）
// 全在 metadata 里，外壳只原样保存、不解释。
//
// 索引是 userData 下的 recording-storage.json，格式与 Demo 1.1.x 桌面扩展写的完全相同：外壳认识的字段
// （id / filename / filePath / partPath / mimeType / size / sha256 / createdAt）之外的键就是 metadata，平铺在同一个对象里。
// 所以老版本留下的录音、正在录的 .part、自选目录升级后原样可用，降级回老版本也读得懂新写的索引。
//
// 四条不变量：
// 1. 写盘先写 .part 再 rename。半截文件不会以正式名字出现。
// 2. 索引里的 size + sha256 是取用前的凭据。文件被改了、被换了就当它不存在；路径对不上时先按 sha256 在
//    录音目录里找回改了名的那个（只认哈希完全相同、且没被别的条目占着的文件）。
// 3. 对页面不给 filePath / partPath（finalizeRecording 的 path 除外，那是告诉用户「存在哪了」）。
// 4. 删除只删索引里那条路径上的文件，不走指纹找回：认错了的代价是销毁用户的文件。

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const INDEX_FILE = 'recording-storage.json'
/** 回放走本地站点（同源、带启动口令），不另注册自定义 scheme。 */
const PLAYBACK_PREFIX = '/__appshell/recording-files/'
const RESERVED = new Set(['id', 'filename', 'filePath', 'partPath', 'mimeType', 'size', 'sha256', 'createdAt'])
const MAX_METADATA_BYTES = 64 * 1024
const ID = /^[A-Za-z0-9-]{1,64}$/

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isErrnoCode(error, code) {
  return isRecord(error) && error.code === code
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function finiteSize(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

function normalizedSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isInside(child, parent) {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

// 光看 mtime 不够：拷贝覆盖会保留 mtime，而 ino/ctime 会变。
function fileVersionKey(stats, sha256) {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${sha256 || ''}`
}

function sameFileVersion(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs
}

/** 页面传来的字节：桌面 IPC 直接给 Uint8Array / ArrayBuffer；与手机端同形的 base64 字符串也收。 */
function toBuffer(value) {
  if (typeof value === 'string') return Buffer.from(value, 'base64')
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value))
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return null
}

/**
 * 文件名由时间戳 + 随机数生成，页面给的名字只贡献扩展名：标题里可能有路径分隔符、冒号、emoji，
 * 各平台文件系统对这些的容忍度不一样。
 */
function createRecordingFilename(filename, date = new Date(), random = crypto.randomInt(0, 10_000)) {
  const parsed = path.parse(cleanText(filename) || 'recording.webm')
  const cleaned = parsed.ext.replace(/[^.a-zA-Z0-9]/g, '').slice(0, 12)
  // 剥完只剩一个点（`a.中文`）不算扩展名：以点结尾的文件名在 Windows 上非法。
  const extension = /^\.[a-zA-Z0-9]+$/.test(cleaned) ? cleaned : '.webm'
  const timestamp = [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((value, index) => String(value).padStart(index === 0 ? 4 : 2, '0')).join('-')
  const suffix = String(Math.max(0, Math.min(9999, Math.trunc(Number(random) || 0)))).padStart(4, '0')
  return `${timestamp}-${suffix}${extension}`
}

/** metadata 校验：普通对象、不碰外壳自己的字段、可 JSON 序列化、不超过 64 KiB。null 值表示删除该键（只在 update 里有意义）。 */
function parseMetadata(value, where) {
  if (value === undefined) return {}
  if (!isRecord(value)) throw new Error(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (RESERVED.has(key)) throw new Error(`${where}.${key} is reserved`)
  }
  let text
  try {
    text = JSON.stringify(value)
  } catch {
    throw new Error(`${where} must be JSON`)
  }
  if (Buffer.byteLength(text) > MAX_METADATA_BYTES) throw new Error(`${where} exceeds 64 KiB`)
  return JSON.parse(text)
}

function metadataOf(entry) {
  const out = {}
  for (const [key, value] of Object.entries(entry)) if (!RESERVED.has(key)) out[key] = value
  return out
}

function applyPatch(entry, patch) {
  const next = { ...entry }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key]
    else next[key] = value
  }
  return next
}

function guessMime(filePath) {
  const extension = path.extname(filePath).toLowerCase()
  if (extension === '.webm') return 'audio/webm'
  if (extension === '.m4a' || extension === '.mp4') return 'audio/mp4'
  if (extension === '.mp3') return 'audio/mpeg'
  if (extension === '.wav') return 'audio/wav'
  if (extension === '.ogg' || extension === '.oga') return 'audio/ogg'
  if (extension === '.aac') return 'audio/aac'
  return 'application/octet-stream'
}

/** 解析成功给区间；null 表示没带 Range（整文件）；false 表示带了但不合法（416）。 */
function parseByteRange(value, size) {
  if (!value) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(value).trim())
  if (!match || size <= 0) return false
  const [, startText, endText] = match
  if (!startText && !endText) return false
  if (!startText) {
    const suffixLength = Number(endText)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return false
    return { start: Math.max(0, size - suffixLength), end: size - 1 }
  }
  const start = Number(startText)
  const requestedEnd = endText ? Number(endText) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start >= size || requestedEnd < start) return false
  return { start, end: Math.min(requestedEnd, size - 1) }
}

function normalizeState(raw, defaultDirectory, installDirectory) {
  const source = isRecord(raw) ? raw : {}
  const saved = typeof source.directory === 'string' && source.directory ? path.resolve(source.directory) : null
  // 保存目录落在安装目录里（很老的版本默认放在可执行文件旁）：升级会把它整个换掉，改回默认目录。
  const insideInstall = saved !== null && installDirectory !== null && isInside(saved, path.resolve(installDirectory))
  return {
    directory: saved && !insideInstall ? saved : path.resolve(defaultDirectory),
    recordings: Array.isArray(source.recordings)
      ? source.recordings.filter(item => isRecord(item) && typeof item.id === 'string' && typeof item.filePath === 'string')
      : [],
    activeRecordings: Array.isArray(source.activeRecordings)
      ? source.activeRecordings.filter(item => isRecord(item) && typeof item.id === 'string' && typeof item.partPath === 'string')
      : [],
  }
}

/**
 * @param {{ userDataPath: string, defaultDirectory: string, installDirectory?: string | null }} options
 *   installDirectory：安装目录（打包后可执行文件所在目录）；索引里的保存目录落在这里面时改回默认目录。
 */
function createRecordingFiles({ userDataPath, defaultDirectory, installDirectory = null }) {
  const indexPath = path.join(userDataPath, INDEX_FILE)
  let statePromise = null
  let updateTail = Promise.resolve()
  let recoveryPromise = null
  let recoveryComplete = false
  const verificationCache = new Map()
  const verificationPromises = new Map()
  const relocationPromises = new Map()
  const pendingChunks = new Map()
  const appendTails = new Map()

  async function loadState() {
    if (!statePromise) {
      statePromise = fsp.readFile(indexPath, 'utf8')
        .then(text => normalizeState(JSON.parse(text), defaultDirectory, installDirectory))
        .catch(async error => {
          // 索引损坏要留着人工恢复，绝不能在下一次录音时被一份空索引覆盖。
          if (!isErrnoCode(error, 'ENOENT')) throw error
          // 老 Windows 版本可能在 rename 失败前删掉了索引；落盘过的 .tmp 里仍有全部条目。
          const temporary = await fsp.readFile(`${indexPath}.tmp`, 'utf8').catch(temporaryError => {
            if (!isErrnoCode(temporaryError, 'ENOENT')) throw temporaryError
            return null
          })
          return normalizeState(temporary === null ? null : JSON.parse(temporary), defaultDirectory, installDirectory)
        })
      // 读失败不缓存：下一次调用重新读（用户可能已经手工修好了索引）。
      const loading = statePromise
      loading.catch(() => { if (statePromise === loading) statePromise = null })
    }
    return statePromise
  }

  async function persist(state) {
    await fsp.mkdir(userDataPath, { recursive: true })
    const temporaryPath = `${indexPath}.tmp`
    await fsp.writeFile(temporaryPath, JSON.stringify(state, null, 2), { encoding: 'utf8', flush: true })
    // 共享冲突（Windows EPERM）时旧索引原样留着，下次再试。
    await fsp.rename(temporaryPath, indexPath)
  }

  /** 所有读-改-写排一条队：并发会读到同一份旧快照、争用同一个 .tmp。 */
  function update(mutator) {
    const operation = updateTail.then(async () => {
      const current = await loadState()
      const next = mutator(current)
      await persist(next)
      statePromise = Promise.resolve(next)
      return next
    })
    updateTail = operation.then(() => undefined, () => undefined)
    return operation
  }

  async function activeRecordingFile(active) {
    try {
      return { filePath: active.partPath, size: (await fsp.stat(active.partPath)).size }
    } catch (error) {
      if (!isErrnoCode(error, 'ENOENT')) throw error
      // rename 可能已经提交、索引还没来得及提交。
      return { filePath: active.filePath, size: (await fsp.stat(active.filePath)).size }
    }
  }

  function finishedEntry(active, size, sha256, patch) {
    const { partPath, ...rest } = active
    return { ...applyPatch(rest, patch), size, sha256 }
  }

  /** 上次运行崩在录音中途：.part 还在，扶正成一条已收尾的录音。每个进程只跑一次，在本进程开录之前。 */
  async function recoverInterrupted() {
    if (recoveryComplete) return
    if (recoveryPromise) return recoveryPromise
    recoveryPromise = (async () => {
      const state = await loadState()
      if (state.activeRecordings.length === 0) return
      const recovered = []
      const resolvedIds = new Set()
      for (const active of state.activeRecordings) {
        try {
          const { filePath, size } = await activeRecordingFile(active)
          // 一帧都没写进来：扶正只会留一条永远用不了的空记录。
          if (size === 0) {
            await fsp.rm(filePath, { force: true })
            resolvedIds.add(active.id)
            continue
          }
          const sha256 = await sha256File(filePath)
          await fsp.mkdir(path.dirname(active.filePath), { recursive: true })
          if (filePath !== active.filePath) await fsp.rename(filePath, active.filePath)
          recovered.push(finishedEntry(active, size, sha256, {}))
          resolvedIds.add(active.id)
        } catch (error) {
          if (!isErrnoCode(error, 'ENOENT')) throw error
        }
      }
      await update(current => ({
        ...current,
        recordings: [...current.recordings, ...recovered.filter(item => !current.recordings.some(existing => existing.id === item.id))],
        activeRecordings: current.activeRecordings.filter(active => !resolvedIds.has(active.id)),
      }))
    })().then(() => {
      recoveryComplete = true
    }).finally(() => {
      recoveryPromise = null
    })
    return recoveryPromise
  }

  async function findById(id) {
    const state = await loadState()
    return state.recordings.find(item => item.id === id) ?? null
  }

  /** 索引里的路径取不到文件：拿 sha256 在当前保存目录与原所在目录（都不递归）里找回改了名的那个。 */
  async function relocateItem(item) {
    const expected = normalizedSha256(item.sha256)
    if (!expected) return null
    const inflight = relocationPromises.get(item.id)
    if (inflight) return inflight
    const task = (async () => {
      const state = await loadState()
      // 别的条目占着的文件不认：两条索引指向同一个文件，删一条会把另一条的音频一起删掉。
      const claimed = new Set(state.recordings.filter(candidate => candidate.id !== item.id).map(candidate => candidate.filePath))
      const expectedSize = finiteSize(item.size)
      const indexedDirectory = cleanText(item.filePath) ? path.dirname(item.filePath) : ''
      for (const directory of [...new Set([state.directory, indexedDirectory])].filter(Boolean)) {
        let entries
        try {
          entries = (await fsp.readdir(directory)).sort()
        } catch {
          continue
        }
        for (const entry of entries) {
          if (entry.endsWith('.part')) continue
          const candidatePath = path.join(directory, entry)
          if (claimed.has(candidatePath)) continue
          const stats = await fsp.stat(candidatePath).catch(() => null)
          if (!stats?.isFile()) continue
          if (expectedSize !== undefined && stats.size !== expectedSize) continue
          if (await sha256File(candidatePath).catch(() => null) !== expected) continue
          await update(current => ({
            ...current,
            recordings: current.recordings.map(candidate => candidate.id === item.id
              ? { ...candidate, filePath: candidatePath, filename: entry } : candidate),
          }))
          return candidatePath
        }
      }
      return null
    })().finally(() => relocationPromises.delete(item.id))
    relocationPromises.set(item.id, task)
    return task
  }

  async function resolveItemFile(item) {
    const indexedSize = finiteSize(item.size)
    const usable = stats => stats.isFile() && (indexedSize === undefined || stats.size === indexedSize)
    const indexed = await fsp.stat(item.filePath).catch(() => null)
    if (indexed && usable(indexed)) return { filePath: item.filePath, stats: indexed }
    const relocated = await relocateItem(item)
    if (!relocated) return null
    const stats = await fsp.stat(relocated).catch(() => null)
    return stats && usable(stats) ? { filePath: relocated, stats } : null
  }

  /** 取用前校验：找得到、大小对、sha256 对。老条目没有 sha256 的顺手补上。 */
  async function verifyItem(item) {
    const resolved = await resolveItemFile(item)
    if (!resolved) return false
    const { filePath, stats: before } = resolved
    const expectedSha256 = normalizedSha256(item.sha256)
    // 写了 sha256 但格式不对：被人改过，不放行。
    if (item.sha256 !== undefined && !expectedSha256) return false
    const cacheKey = fileVersionKey(before, expectedSha256)
    const cached = verificationCache.get(item.id)
    if (cached?.key === cacheKey) return cached.valid
    const pendingKey = `${item.id}:${cacheKey}`
    const inflight = verificationPromises.get(pendingKey)
    if (inflight) return inflight
    const verification = (async () => {
      try {
        const actualSha256 = await sha256File(filePath)
        const after = await fsp.stat(filePath)
        if (!sameFileVersion(before, after)) return false
        const valid = !expectedSha256 || actualSha256 === expectedSha256
        verificationCache.set(item.id, { key: fileVersionKey(after, expectedSha256 || actualSha256), valid })
        if (!valid) return false
        if (!expectedSha256) {
          await update(current => ({
            ...current,
            recordings: current.recordings.map(candidate => candidate.id === item.id
              ? { ...candidate, size: after.size, sha256: actualSha256 } : candidate),
          }))
        }
        return true
      } catch {
        return false
      }
    })().finally(() => verificationPromises.delete(pendingKey))
    verificationPromises.set(pendingKey, verification)
    return verification
  }

  /** 校验通过时重读一次当前那条（校验途中可能补过 sha256、改过路径），否则 null。 */
  async function verifiedItem(item) {
    return (await verifyItem(item)) ? findById(item.id) : null
  }

  async function flushActiveChunks(active) {
    const chunks = pendingChunks.get(active.id)
    if (!chunks?.length) return
    const handle = await fsp.open(active.partPath, 'r+')
    try {
      while (chunks.length > 0) {
        const chunk = chunks[0]
        if (chunk.offset === undefined) {
          chunk.offset = (await handle.stat()).size
        } else {
          // 上一次的回滚也可能失败：先恢复原边界再重试，绝不接在半截字节后面。
          await handle.truncate(chunk.offset)
          await handle.sync()
        }
        const size = chunk.offset
        try {
          let written = 0
          while (written < chunk.bytes.length) {
            const result = await handle.write(chunk.bytes, written, chunk.bytes.length - written, size + written)
            if (result.bytesWritten <= 0) throw new Error('recording write made no progress')
            written += result.bytesWritten
          }
          await handle.sync()
          chunks.shift()
        } catch (error) {
          // 写失败也可能已经写进去一截：回滚后保留这一块待重试，恢复出的音频里不会有重复字节。
          await handle.truncate(size)
          await handle.sync()
          throw error
        }
      }
      pendingChunks.delete(active.id)
    } finally {
      await handle.close()
    }
  }

  function publicRecording(entry) {
    return {
      id: entry.id,
      filename: entry.filename,
      mimeType: entry.mimeType,
      size: entry.size,
      sha256: normalizedSha256(entry.sha256),
      createdAt: entry.createdAt ?? null,
      metadata: metadataOf(entry),
    }
  }

  function publicActive(entry) {
    return { id: entry.id, filename: entry.filename, mimeType: entry.mimeType, createdAt: entry.createdAt ?? null, metadata: metadataOf(entry) }
  }

  const files = {
    indexPath,

    async getSettings() {
      const state = await loadState()
      return { directory: state.directory, defaultDirectory: path.resolve(defaultDirectory) }
    },

    async setDirectory(directory) {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('directory must be an absolute path')
      const resolved = path.resolve(directory)
      await fsp.mkdir(resolved, { recursive: true })
      const state = await update(current => ({ ...current, directory: resolved }))
      return { directory: state.directory, defaultDirectory: path.resolve(defaultDirectory) }
    },

    async begin({ filename, mimeType, metadata } = {}) {
      const extra = parseMetadata(metadata, 'metadata')
      await recoverInterrupted()
      const state = await loadState()
      await fsp.mkdir(state.directory, { recursive: true })
      const id = crypto.randomUUID()
      const generated = path.parse(createRecordingFilename(filename))
      const name = `${generated.name}-${id}${generated.ext}`
      const filePath = path.join(state.directory, name)
      const active = {
        ...extra,
        id,
        filename: name,
        filePath,
        partPath: `${filePath}.part`,
        mimeType: cleanText(mimeType) || guessMime(filePath),
        createdAt: new Date().toISOString(),
      }
      await fsp.writeFile(active.partPath, new Uint8Array(), { flag: 'wx', flush: true })
      await update(current => ({ ...current, activeRecordings: [...current.activeRecordings, active] }))
      return { id, filename: name, mimeType: active.mimeType }
    },

    /** 每块都 fsync 后才返回：断电最多丢正在写的这一块。写失败抛错，这一块留着，下次 append / finalize 先补它。 */
    async append({ id, data }) {
      const state = await loadState()
      const active = state.activeRecordings.find(item => item.id === id)
      if (!active) return { ok: false }
      const chunk = toBuffer(data)
      if (!chunk) throw new Error('data must be bytes or base64')
      if (chunk.byteLength === 0) return { ok: true }
      const operation = (appendTails.get(id) ?? Promise.resolve()).then(async () => {
        const chunks = pendingChunks.get(id) ?? []
        chunks.push({ bytes: chunk })
        pendingChunks.set(id, chunks)
        await flushActiveChunks(active)
      })
      const settled = operation.then(() => undefined, () => undefined)
      appendTails.set(id, settled)
      await operation
      if (appendTails.get(id) === settled) appendTails.delete(id)
      return { ok: true }
    },

    /** 收尾：补写留着的块、算 sha256、.part → 正式名、进索引。没有任何字节时删掉文件，recording 为 null。 */
    async finalizeRecording({ id, metadata } = {}) {
      const patch = parseMetadata(metadata, 'metadata')
      const state = await loadState()
      const active = state.activeRecordings.find(item => item.id === id)
      if (!active) {
        // 已经收过尾（重复调用 / 崩溃恢复抢先扶正）：把那条回给调用方，不当失败。
        const existing = state.recordings.find(item => item.id === id)
        return existing ? { recording: publicRecording(existing), path: existing.filePath } : { recording: null, path: null }
      }
      await appendTails.get(id)
      await flushActiveChunks(active)
      const { filePath, size } = await activeRecordingFile(active)
      if (size === 0) {
        await fsp.rm(filePath, { force: true })
        await update(current => ({ ...current, activeRecordings: current.activeRecordings.filter(item => item.id !== id) }))
        return { recording: null, path: null }
      }
      const sha256 = await sha256File(filePath)
      if (filePath !== active.filePath) await fsp.rename(filePath, active.filePath)
      const finalized = await update(current => {
        if (current.recordings.some(existing => existing.id === id)) {
          return { ...current, activeRecordings: current.activeRecordings.filter(candidate => candidate.id !== id) }
        }
        // update() 可能与收尾并行改过 active 的 metadata：以队列里最新的那份为底，再叠这次收尾的补丁。
        const latest = current.activeRecordings.find(candidate => candidate.id === id) ?? active
        return {
          ...current,
          recordings: [...current.recordings, finishedEntry(latest, size, sha256, patch)],
          activeRecordings: current.activeRecordings.filter(candidate => candidate.id !== id),
        }
      })
      const entry = finalized.recordings.find(candidate => candidate.id === id)
      return entry ? { recording: publicRecording(entry), path: entry.filePath } : { recording: null, path: null }
    },

    async discard({ id } = {}) {
      const state = await loadState()
      const active = state.activeRecordings.find(item => item.id === id)
      if (!active) return { ok: false }
      await appendTails.get(id)
      pendingChunks.delete(id)
      await fsp.rm(active.partPath, { force: true })
      await update(current => ({ ...current, activeRecordings: current.activeRecordings.filter(candidate => candidate.id !== id) }))
      return { ok: true }
    },

    /** 全部已收尾的录音（不校验文件，便宜）与本进程之外留下、正在恢复的不算；active 只列本进程正在录的。 */
    async list() {
      await recoverInterrupted()
      const state = await loadState()
      return { recordings: state.recordings.map(publicRecording), active: state.activeRecordings.map(publicActive) }
    },

    /** 校验过的一条（含 size / sha256）；文件没了、被改了回 null。 */
    async get({ id } = {}) {
      const item = await findById(id)
      const verified = item && await verifiedItem(item)
      return { recording: verified ? publicRecording(verified) : null }
    },

    async read({ id } = {}) {
      const item = await findById(id)
      const verified = item && await verifiedItem(item)
      if (!verified) return { recording: null }
      return { recording: publicRecording(verified), data: new Uint8Array(await fsp.readFile(verified.filePath)) }
    },

    /** 浅合并 metadata（值为 null 删除该键）；已收尾的与正在录的都可以改。不存在回 ok:false。 */
    async update({ id, metadata } = {}) {
      const patch = parseMetadata(metadata, 'metadata')
      let found = false
      await update(current => ({
        ...current,
        recordings: current.recordings.map(item => {
          if (item.id !== id) return item
          found = true
          return applyPatch(item, patch)
        }),
        activeRecordings: current.activeRecordings.map(item => {
          if (item.id !== id) return item
          found = true
          return applyPatch(item, patch)
        }),
      }))
      return { ok: found }
    },

    /** 删掉一条已收尾的录音及其文件（只删索引里那条路径，见不变量 4）。 */
    async remove({ id } = {}) {
      const item = await findById(id)
      if (!item) return { ok: false }
      await fsp.rm(item.filePath, { force: true })
      await update(current => ({ ...current, recordings: current.recordings.filter(candidate => candidate.id !== id) }))
      verificationCache.delete(id)
      return { ok: true }
    },

    async playbackUrl({ id } = {}) {
      const item = await findById(id)
      const verified = item && await verifiedItem(item)
      return { url: verified ? `${PLAYBACK_PREFIX}${encodeURIComponent(verified.id)}` : null }
    },

    /** 主进程内部（上传用）：校验过的绝对路径、大小与 sha256。不过 IPC。 */
    async describe(id) {
      const item = await findById(id)
      const verified = item && await verifiedItem(item)
      if (!verified) return null
      const stats = await fsp.stat(verified.filePath).catch(() => null)
      if (!stats?.isFile()) return null
      return {
        filePath: verified.filePath,
        filename: verified.filename,
        mimeType: verified.mimeType,
        size: stats.size,
        sha256: normalizedSha256(verified.sha256) || await sha256File(verified.filePath),
      }
    },

    /**
     * 本地站点上的回放：GET/HEAD {PLAYBACK_PREFIX}<id>，支持 Range（拖进度条要 206）。
     * 返回 true 表示这个请求归它管（已经写了响应）。
     */
    serve(req, res) {
      const pathname = (req.url || '').split('?')[0]
      if (!pathname.startsWith(PLAYBACK_PREFIX)) return false
      void (async () => {
        let id = ''
        try {
          id = decodeURIComponent(pathname.slice(PLAYBACK_PREFIX.length))
        } catch {
          id = ''
        }
        if (!['GET', 'HEAD'].includes(req.method) || !ID.test(id)) {
          res.writeHead(404).end()
          return
        }
        const described = await files.describe(id).catch(() => null)
        if (!described) {
          res.writeHead(404).end()
          return
        }
        const size = described.size
        const range = parseByteRange(req.headers.range, size)
        const headers = { 'accept-ranges': 'bytes', 'content-type': described.mimeType || guessMime(described.filePath), 'cache-control': 'no-store' }
        if (range === false) {
          res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }).end()
          return
        }
        const start = range?.start ?? 0
        const end = range?.end ?? Math.max(0, size - 1)
        headers['content-length'] = size === 0 ? 0 : end - start + 1
        if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`
        res.writeHead(range ? 206 : 200, headers)
        if (req.method === 'HEAD' || size === 0) {
          res.end()
          return
        }
        const stream = fs.createReadStream(described.filePath, { start, end })
        stream.on('error', () => res.destroy())
        stream.pipe(res)
      })().catch(() => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
      return true
    },
  }
  return files
}

/**
 * IPC 注册。begin 过、还没 finalize / discard 的 id 记在本进程里：退出确认与「正在录」只看它们。
 * dialog 由调用方传入（主进程的 electron.dialog），便于测试时不加载 electron。
 */
function registerRecordingFiles({ guard, files, dialog, windowOf }) {
  const activeIds = new Set()
  const idOf = value => {
    if (typeof value !== 'string' || !ID.test(value)) throw new Error('invalid id')
    return value
  }

  guard.handle('appshell:recordingFiles:getSettings', async () => files.getSettings())
  guard.handle('appshell:recordingFiles:chooseDirectory', async ({ title }, { sender }) => {
    const settings = await files.getSettings()
    const options = { defaultPath: settings.directory, properties: ['openDirectory', 'createDirectory'], ...(typeof title === 'string' && title ? { title } : {}) }
    const window = windowOf(sender)
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return { ...settings, changed: false }
    return { ...(await files.setDirectory(result.filePaths[0])), changed: true }
  })
  guard.handle('appshell:recordingFiles:begin', async options => {
    const began = await files.begin(options)
    activeIds.add(began.id)
    return began
  })
  guard.handle('appshell:recordingFiles:append', async ({ id, data }) => files.append({ id: idOf(id), data }))
  guard.handle('appshell:recordingFiles:finalize', async ({ id, metadata }) => {
    const result = await files.finalizeRecording({ id: idOf(id), metadata })
    activeIds.delete(id)
    return result
  })
  guard.handle('appshell:recordingFiles:discard', async ({ id }) => {
    const result = await files.discard({ id: idOf(id) })
    activeIds.delete(id)
    return result
  })
  guard.handle('appshell:recordingFiles:list', async () => files.list())
  guard.handle('appshell:recordingFiles:get', async ({ id }) => files.get({ id: idOf(id) }))
  guard.handle('appshell:recordingFiles:read', async ({ id }) => files.read({ id: idOf(id) }))
  guard.handle('appshell:recordingFiles:update', async ({ id, metadata }) => files.update({ id: idOf(id), metadata }))
  guard.handle('appshell:recordingFiles:remove', async ({ id }) => files.remove({ id: idOf(id) }))
  guard.handle('appshell:recordingFiles:playbackUrl', async ({ id }) => files.playbackUrl({ id: idOf(id) }))

  return {
    /** 本进程开了还没收尾的录音。 */
    hasActive: () => activeIds.size > 0,
  }
}

module.exports = {
  INDEX_FILE, PLAYBACK_PREFIX, createRecordingFiles, registerRecordingFiles, createRecordingFilename, parseByteRange,
  parseMetadata,
}
