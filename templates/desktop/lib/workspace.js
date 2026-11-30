'use strict'
// 本地工作区（能力组 workspace / textExtract，桌面）：用户亲手选定的文件夹上的文件原语、同步扫描、
// 签名地址直传、脚本运行，以及从工作区文件里提取文字。
//
// 原生只给原语与安全规则，不知道「项目」是什么：文件夹归哪个业务对象（tag 只是网页自己写的不透明标签）、
// 同步基线怎么比较、工具调用怎么分发，全在网页。安全规则留在这里：
// 1. 只能访问用户在系统目录选择框里选过的文件夹（workspaceId 是随机 UUID，绝对路径不出主进程，页面只拿到文件夹名）。
// 2. 路径一律是相对工作区根的 POSIX 路径：不以 / 开头、不含 . / .. 段、不含反斜杠与 NUL、不是盘符路径；
//    拼出的路径 realpath 后必须仍在根目录的 realpath 之内（防符号链接逃逸）；遍历不进符号链接目录、
//    跳过指向根外的链接，只认普通文件与目录（FIFO、设备文件等一律不碰）。
// 3. 排除规则（配置 workspace.defaultIgnore + 该工作区自己的规则，gitignore 子集）命中的路径视为不存在。
// 4. 写入 / 删除 / 写回都带期望摘要做乐观并发：同目录临时文件 + rename，失败不留半截文件；删除移入系统废纸篓。
// 5. 直传 / 下载只接受 https，且主机必须在配置 workspace.allowedHosts（本域或其子域）里；不跟随重定向。
// 6. 脚本：只接受「解释器 + 工作区内的脚本文件 + 参数」，不经 shell；必须先由用户在本机确认框里允许
//    （网页不能静默打开）；有超时、取消、输出上限与并发上限。
//
// 失败时抛 WorkspaceError，message 形如「[code] 说明」：contextBridge 只保留 Error 的 message，
// 网页按前缀里的 code 分支（code 列表见 docs/capabilities-v2.md §3.5）。

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const vm = require('node:vm')
const { spawn: nodeSpawn } = require('node:child_process')
const { ExtractError, extractText, looksBinary, isPlainTextName } = require('./textExtract')

const LIMITS = Object.freeze({
  pathMaxLength: 1024,
  filesDefault: 200,
  filesMax: 1000,
  depthMax: 8,
  searchDefault: 50,
  searchMax: 200,
  queryMaxLength: 512,
  /** 单文件上限（读、写、直传、下载、提取）。 */
  fileMaxBytes: 25 * 1024 * 1024,
  /** 内容搜索跳过大于此值的文件。 */
  searchFileMaxBytes: 5 * 1024 * 1024,
  searchScanMaxFiles: 5000,
  /** 列表遍历最多看的条目数，防超大目录卡住主进程。 */
  listScanMaxEntries: 20000,
  statsMaxFiles: 200000,
  /** 同步扫描最多的文件数，超过即截断。 */
  scanMaxFiles: 20000,
  lineTextMaxChars: 512,
  extractMaxChars: 1000000,
  ignoreRulesMax: 512,
  ignoreRuleMaxLength: 256,
  tagMaxLength: 128,
  workspacesMax: 200,
  stateMaxBytes: 16 * 1024 * 1024,
  defaultTimeoutMs: 60000,
  maxTimeoutMs: 600000,
  transferTimeoutMs: 5 * 60000,
  scriptOutputMaxBytes: 64 * 1024,
  scriptKillGraceMs: 3000,
  scriptMaxArgs: 64,
  scriptArgMaxLength: 1024,
  scriptMaxConcurrent: 4,
})

/** 正则匹配每片最多跑这么久：在工作区超时（timeoutMs）之前先中断，按 timeout 回报。 */
const REGEX_SLICE_MS = 1000

class WorkspaceError extends Error {
  constructor(code, message) {
    super(`[${code}] ${message}`)
    this.name = 'WorkspaceError'
    this.code = code
  }
}

const fail = (code, message) => new WorkspaceError(code, message)
const invalid = message => fail('invalid_argument', message)

// ─── 参数收窄（页面传来的一律当不可信） ──────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHA256 = /^[0-9a-f]{64}$/
const RUN_ID = /^[A-Za-z0-9_.:-]{1,128}$/
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection'])

function record(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${where} 必须是对象`)
  return value
}

function workspaceIdOf(payload) {
  const id = payload.workspaceId
  if (typeof id !== 'string' || !UUID.test(id)) throw invalid('workspaceId 不合法')
  return id
}

function optionalInt(value, name, min, max, fallback) {
  if (value === undefined || value === null) return fallback
  if (!Number.isInteger(value) || value < min || value > max) throw invalid(`${name} 必须是 ${min}–${max} 的整数`)
  return value
}

function requiredInt(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw invalid(`${name} 必须是 ${min}–${max} 的整数`)
  return value
}

function optionalBool(value, name) {
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw invalid(`${name} 必须是布尔`)
  return value
}

function expectSha(value, name, { nullable }) {
  if (value === null && nullable) return null
  if (typeof value !== 'string' || !SHA256.test(value)) throw invalid(`${name} 必须是 64 位小写十六进制 SHA-256${nullable ? ' 或 null' : ''}`)
  return value
}

function encodingOf(value) {
  if (value !== 'utf8' && value !== 'base64') throw invalid('encoding 只能是 utf8 或 base64')
  return value
}

function tagOf(value) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string' || !value || value.length > LIMITS.tagMaxLength || /[\0-\x1f]/.test(value)) {
    throw invalid(`tag 是 1–${LIMITS.tagMaxLength} 个字符的字符串，或 null`)
  }
  return value
}

/** 排除规则清洗：去空白行、去重、截掉超长的、限条数。 */
function cleanIgnoreRules(rules) {
  const out = []
  for (const rule of rules) {
    if (typeof rule !== 'string') continue
    const trimmed = rule.trim()
    if (!trimmed || trimmed.length > LIMITS.ignoreRuleMaxLength || out.includes(trimmed)) continue
    out.push(trimmed)
    if (out.length >= LIMITS.ignoreRulesMax) break
  }
  return out
}

function ignoreOf(value) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > LIMITS.ignoreRulesMax * 2) throw invalid(`排除规则必须是字符串数组（最多 ${LIMITS.ignoreRulesMax} 条）`)
  return cleanIgnoreRules(value)
}

function headersOf(value) {
  if (value === undefined || value === null) return {}
  const headers = record(value, 'headers')
  const entries = Object.entries(headers)
  if (entries.length > 32) throw invalid('headers 最多 32 项')
  const out = {}
  for (const [name, val] of entries) {
    if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) throw invalid(`不允许的请求头 ${name}`)
    if (typeof val !== 'string' || val.length > 4096 || /[\r\n\0]/.test(val)) throw invalid(`请求头 ${name} 的值不合法`)
    out[name] = val
  }
  return out
}

function formFieldsOf(value) {
  const fields = record(value, 'formFields')
  const entries = Object.entries(fields)
  if (entries.length > 64) throw invalid('formFields 最多 64 项')
  for (const [name, val] of entries) {
    if (!name || name.length > 256 || typeof val !== 'string' || val.length > 16384) throw invalid(`表单字段 ${name} 不合法`)
  }
  return fields
}

/** 直传 / 下载地址：只接受 https，主机必须是 allowedHosts 里的域名或其子域。 */
function checkUrl(value, allowedHosts) {
  if (typeof value !== 'string' || value.length > 8192) throw invalid('url 不合法')
  let url
  try {
    url = new URL(value)
  } catch {
    throw invalid('url 不合法')
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw fail('host_not_allowed', '只允许不带凭据的 https 地址')
  const host = url.hostname.toLowerCase()
  if (!allowedHosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`))) {
    throw fail('host_not_allowed', `地址不在 workspace.allowedHosts 里：${host}`)
  }
  return url.toString()
}

// ─── 相对路径 ───────────────────────────────────────────────────

/**
 * real 是否等于 rootReal 或在其之下。两边都必须已经 realpath 过（realpath 给的是磁盘上的真实大小写），
 * 所以按字节比较：大小写敏感的卷上同名不同大小写的兄弟目录不能被当成根目录内。
 */
function isWithinRoot(rootReal, real) {
  if (real === rootReal) return true
  const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep
  return real.startsWith(prefix)
}

/** 校验并规范化相对路径。空串（或缺省）表示根目录，仅在 allowRoot 时允许。 */
function normalizeRelativePath(input, allowRoot) {
  if (input !== undefined && input !== null && typeof input !== 'string') throw invalid('路径必须是字符串')
  const value = (input ?? '').trim()
  if (value.length > LIMITS.pathMaxLength) throw invalid('路径过长')
  if (value.includes('\0')) throw invalid('路径不合法')
  if (value === '') {
    if (allowRoot) return ''
    throw invalid('缺少文件路径')
  }
  if (value.startsWith('/') || value.startsWith('\\') || /^[a-zA-Z]:/.test(value) || value.includes('\\')) {
    throw fail('path_outside', '路径必须是工作区内的相对路径')
  }
  const segments = value.replace(/\/+$/, '').split('/')
  for (const segment of segments) {
    if (segment === '..') throw fail('path_outside', '路径不能离开工作区')
    if (segment === '' || segment === '.') throw invalid('路径不合法')
  }
  return segments.join('/')
}

// ─── 排除规则：gitignore 语法的一个够用子集 ─────────────────────────
// 支持：空行与 # 注释、! 取反、结尾 / 只匹配目录、开头或中间出现 / 时相对根目录锚定、否则匹配任意层级的名字；
// 通配 * ? [...] 与 **。后出现的规则覆盖先出现的。父目录被排除时子项一律排除（git 也是这样）。

function escapeChar(ch) {
  return /[\\^$.*+?()[\]{}|/]/.test(ch) ? `\\${ch}` : ch
}

/** glob 片段 → 正则源码。`*` 不跨 /，`**` 跨任意层。 */
function globToRegexSource(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if (ch === '[') {
      const end = glob.indexOf(']', i + 2)
      if (end < 0) {
        out += '\\['
        continue
      }
      let body = glob.slice(i + 1, end)
      if (body.startsWith('!')) body = `^${body.slice(1)}`
      out += `[${body.replace(/\\/g, '\\\\')}]`
      i = end
    } else {
      out += escapeChar(ch)
    }
  }
  return out
}

function compileRule(raw) {
  let line = raw.replace(/\s+$/, '')
  if (!line || line.startsWith('#')) return null
  let negate = false
  if (line.startsWith('!')) {
    negate = true
    line = line.slice(1)
  }
  let dirOnly = false
  if (line.endsWith('/')) {
    dirOnly = true
    line = line.replace(/\/+$/, '')
  }
  if (!line) return null
  const anchored = line.includes('/')
  if (line.startsWith('/')) line = line.replace(/^\/+/, '')
  if (!line) return null
  const source = globToRegexSource(line)
  try {
    return { negate, dirOnly, regex: new RegExp(anchored ? `^${source}$` : `(?:^|/)${source}$`) }
  } catch {
    return null
  }
}

function compileIgnoreRules(rules) {
  const compiled = rules.map(compileRule).filter(rule => rule !== null)
  return {
    ignores(relPath, isDir) {
      let ignored = false
      for (const rule of compiled) {
        if (rule.dirOnly && !isDir) continue
        if (rule.regex.test(relPath)) ignored = !rule.negate
      }
      return ignored
    },
  }
}

/** 按路径直取时：任一祖先目录被排除，或自身被排除，都算排除。 */
function isIgnoredPath(matcher, relPath, isDir) {
  const parts = relPath.split('/')
  for (let i = 1; i < parts.length; i++) {
    if (matcher.ignores(parts.slice(0, i).join('/'), true)) return true
  }
  return matcher.ignores(relPath, isDir)
}

/** 搜索参数里的 glob（如 **\/*.md）：不含 / 时只比文件名，含 / 时比整条相对路径。 */
function compileSearchGlob(glob) {
  const trimmed = glob.trim()
  if (!trimmed) return null
  const source = globToRegexSource(trimmed.replace(/^\/+/, ''))
  let regex
  try {
    regex = trimmed.includes('/') ? new RegExp(`^${source}$`) : new RegExp(`(?:^|/)${source}$`)
  } catch {
    throw invalid('glob 不合法')
  }
  return relPath => regex.test(relPath)
}

// ─── 文件系统原语 ─────────────────────────────────────────────────

function fsFailure(error) {
  const code = error && error.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return fail('not_found', '文件或目录不存在')
  if (code === 'EACCES' || code === 'EPERM') return fail('permission_denied', '没有权限访问该文件')
  return fail('internal', '读取本地文件失败')
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function checkDeadline(deadline) {
  if (deadline !== undefined && Date.now() > deadline) throw fail('timeout', '操作超时')
}

/** 授权记录 → 根目录真实路径与排除规则匹配器；文件夹不在了回 unavailable。 */
async function resolveRoot(grant, defaultIgnore) {
  try {
    const real = await fsp.realpath(grant.root)
    const stats = await fsp.stat(real)
    if (!stats.isDirectory()) throw fail('unavailable', '工作区文件夹已不存在')
    return { real, matcher: compileIgnoreRules([...defaultIgnore, ...grant.ignore]) }
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    throw fail('unavailable', '工作区文件夹已不存在或无法访问')
  }
}

/** 相对路径 → 根目录内的真实路径与 stat；越界、排除、不存在、特殊文件都在这里拦。 */
async function resolveInside(resolved, rel) {
  const joined = rel ? path.join(resolved.real, ...rel.split('/')) : resolved.real
  let real
  try {
    real = await fsp.realpath(joined)
  } catch (error) {
    throw fsFailure(error)
  }
  if (!isWithinRoot(resolved.real, real)) throw fail('path_outside', '路径不在工作区内')
  let stats
  try {
    stats = await fsp.stat(real)
  } catch (error) {
    throw fsFailure(error)
  }
  if (!stats.isDirectory() && !stats.isFile()) throw invalid('只能访问普通文件与目录')
  if (rel && isIgnoredPath(resolved.matcher, rel, stats.isDirectory())) throw fail('not_found', '文件或目录不存在')
  return { real, stats }
}

/**
 * 广度优先遍历（只在根目录之内）。符号链接：指向根目录内的文件照常给出，目录不进入；
 * 指向根目录外或解析失败的跳过。被排除的目录不进入；特殊文件跳过。visit 返回 false 时停止。
 */
async function walk(resolved, startRel, maxDepth, visit, deadline) {
  const queue = [{ rel: startRel, depth: 0 }]
  while (queue.length > 0) {
    const current = queue.shift()
    checkDeadline(deadline)
    const dirPath = current.rel ? path.join(resolved.real, ...current.rel.split('/')) : resolved.real
    let dirents
    try {
      dirents = await fsp.readdir(dirPath, { withFileTypes: true })
    } catch {
      continue
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const dirent of dirents) {
      const rel = current.rel ? `${current.rel}/${dirent.name}` : dirent.name
      const full = path.join(dirPath, dirent.name)
      let stats
      let followable = true
      try {
        if (dirent.isSymbolicLink()) {
          const real = await fsp.realpath(full)
          if (!isWithinRoot(resolved.real, real)) continue
          stats = await fsp.stat(real)
          followable = false
        } else {
          stats = await fsp.lstat(full)
        }
      } catch {
        continue
      }
      const isDir = stats.isDirectory()
      if (!isDir && !stats.isFile()) continue
      if (resolved.matcher.ignores(rel, isDir)) continue
      if (!(await visit({ rel, isDir, stats }))) return false
      if (isDir && followable && current.depth + 1 < maxDepth) queue.push({ rel, depth: current.depth + 1 })
    }
  }
  return true
}

/**
 * 写入目标：越界、排除、目录、特殊文件，以及 textOnly 时的非纯文本文件名都在这里拦。
 * 已存在时 stats 是它的 stat；新建时 stats 为 null，missingDir 是还需要创建的父目录。
 */
async function resolveWriteTarget(resolved, rel, { textOnly }) {
  if (isIgnoredPath(resolved.matcher, rel, false)) throw fail('not_found', '该路径在排除规则内')
  if (textOnly && !isPlainTextName(rel)) throw fail('unsupported_format', '只能写入纯文本文件')
  const segments = rel.split('/')
  const joined = path.join(resolved.real, ...segments)
  try {
    const real = await fsp.realpath(joined)
    if (!isWithinRoot(resolved.real, real)) throw fail('path_outside', '路径不在工作区内')
    const stats = await fsp.stat(real)
    if (stats.isDirectory()) throw invalid('路径是目录，不是文件')
    if (!stats.isFile()) throw invalid('只能写入普通文件')
    return { real, stats, missingDir: null }
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    if (!error || error.code !== 'ENOENT') throw fsFailure(error)
  }
  // 新建：从父目录往上找最近的已存在祖先，它的 realpath 必须在根目录内且是目录。
  for (let depth = segments.length - 1; depth >= 0; depth--) {
    const ancestor = path.join(resolved.real, ...segments.slice(0, depth))
    let real
    try {
      real = await fsp.realpath(ancestor)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw fsFailure(error)
    }
    if (!isWithinRoot(resolved.real, real)) throw fail('path_outside', '路径不在工作区内')
    const stats = await fsp.stat(real).catch(error => { throw fsFailure(error) })
    if (!stats.isDirectory()) throw invalid('父路径不是目录')
    const rest = segments.slice(depth)
    const missing = rest.length > 1 ? path.join(real, ...rest.slice(0, -1)) : null
    return { real: path.join(real, ...rest), stats: null, missingDir: missing }
  }
  throw fail('unavailable', '工作区文件夹已不存在或无法访问')
}

/** 同目录临时文件 + rename：替换是原子的，失败时清掉临时文件。保留原文件权限位。 */
async function atomicWrite(target, data) {
  try {
    if (target.missingDir) await fsp.mkdir(target.missingDir, { recursive: true })
    const temp = path.join(path.dirname(target.real), `.${path.basename(target.real)}.appshell-${crypto.randomBytes(6).toString('hex')}.tmp`)
    try {
      await fsp.writeFile(temp, data, { flag: 'wx', mode: target.stats ? target.stats.mode & 0o777 : 0o644 })
      await fsp.rename(temp, target.real)
    } catch (error) {
      await fsp.rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    const code = error && error.code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw fail('permission_denied', '没有权限写入该文件')
    if (code === 'ENOSPC') throw fail('internal', '磁盘空间不足')
    throw fail('internal', '写入本地文件失败')
  }
}

async function readAll(real) {
  try {
    return await fsp.readFile(real)
  } catch (error) {
    throw fsFailure(error)
  }
}

// ─── 文件操作（不依赖 electron，单测直接在临时目录里跑） ──────────────────

function encodeCursor(offset) {
  return offset > 0 ? Buffer.from(`o:${offset}`, 'utf8').toString('base64url') : null
}

function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0
  if (typeof cursor !== 'string' || cursor.length > 64) throw invalid('分页游标无效')
  const match = /^o:(\d{1,9})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'))
  if (!match) throw invalid('分页游标无效')
  return Number(match[1])
}

const deadlineOf = payload => Date.now() + optionalInt(payload.timeoutMs, 'timeoutMs', 1, LIMITS.maxTimeoutMs, LIMITS.defaultTimeoutMs)

async function listFiles(resolved, payload) {
  const rel = normalizeRelativePath(payload.dir, true)
  const depth = optionalInt(payload.depth, 'depth', 1, LIMITS.depthMax, 1)
  const limit = optionalInt(payload.limit, 'limit', 1, LIMITS.filesMax, LIMITS.filesDefault)
  const offset = decodeCursor(payload.cursor)
  const deadline = deadlineOf(payload)
  const start = await resolveInside(resolved, rel)
  if (!start.stats.isDirectory()) throw invalid('路径不是目录')
  const all = []
  await walk(resolved, rel, depth, item => {
    all.push({ path: item.rel, isDir: item.isDir, size: item.isDir ? 0 : item.stats.size, modifiedAt: item.stats.mtimeMs })
    return all.length < LIMITS.listScanMaxEntries
  }, deadline)
  all.sort((a, b) => a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const page = all.slice(offset, offset + limit)
  const next = offset + page.length
  return { entries: page, cursor: next < all.length ? encodeCursor(next) : null }
}

function buildMatcher(payload) {
  const query = payload.query
  if (typeof query !== 'string' || !query || query.length > LIMITS.queryMaxLength) throw invalid('搜索词为空或过长')
  const regex = optionalBool(payload.regex, 'regex')
  const caseSensitive = optionalBool(payload.caseSensitive, 'caseSensitive')
  if (regex) {
    // 页面给的正则可能灾难性回溯（如 ^(a+)+$）：放到独立 vm 上下文里跑，每片带超时，卡住也能中断。
    const ctx = vm.createContext({ source: query, flags: caseSensitive ? 'u' : 'iu', input: null, max: 0 })
    try {
      vm.runInContext('globalThis.re = new RegExp(source, flags)', ctx)
    } catch {
      throw invalid('正则表达式无效')
    }
    const one = new vm.Script('re.lastIndex = 0; re.test(input)')
    const many = new vm.Script('(() => { const out = []; for (let i = 0; i < input.length && out.length < max; i++) { if (re.test(input[i])) out.push(i) } return out })()')
    let input = ''
    let max = 0
    const run = (script, deadline) => {
      ctx.input = input
      ctx.max = max
      const remaining = deadline === undefined ? REGEX_SLICE_MS : deadline - Date.now()
      const timeout = Math.max(1, Math.min(REGEX_SLICE_MS, remaining))
      try {
        return script.runInContext(ctx, { timeout })
      } catch (error) {
        if (error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw fail('timeout', '正则匹配超时')
        throw error
      }
    }
    return {
      test(text, deadline) {
        input = text
        max = 0
        return Boolean(run(one, deadline))
      },
      lines(array, limit, deadline) {
        input = array
        max = limit
        // 返回值是另一个 vm 上下文里的数组：拷回本上下文再用。
        return Array.from(run(many, deadline))
      },
    }
  }
  let test
  if (caseSensitive) {
    test = text => text.includes(query)
  } else {
    const lowered = query.toLowerCase()
    test = text => text.toLowerCase().includes(lowered)
  }
  return {
    test,
    lines(array, limit) {
      const out = []
      for (let i = 0; i < array.length && out.length < limit; i++) if (test(array[i])) out.push(i)
      return out
    },
  }
}

function truncateLine(line) {
  const chars = Array.from(line.trim())
  return chars.length > LIMITS.lineTextMaxChars ? `${chars.slice(0, LIMITS.lineTextMaxChars - 1).join('')}…` : chars.join('')
}

/** 文件名匹配在前（line 为 0），再按文件顺序列内容匹配；跳过二进制与大文件。 */
async function searchFiles(resolved, payload) {
  const matches = buildMatcher(payload)
  if (payload.glob !== undefined && payload.glob !== null && typeof payload.glob !== 'string') throw invalid('glob 必须是字符串')
  const globMatch = payload.glob ? compileSearchGlob(payload.glob) : null
  const limit = optionalInt(payload.limit, 'limit', 1, LIMITS.searchMax, LIMITS.searchDefault)
  const deadline = deadlineOf(payload)
  const files = []
  let truncated = false
  await walk(resolved, '', LIMITS.depthMax * 4, item => {
    if (item.isDir) return true
    if (globMatch && !globMatch(item.rel)) return true
    if (files.length >= LIMITS.searchScanMaxFiles) {
      truncated = true
      return false
    }
    files.push(item)
    return true
  }, deadline)
  const nameHits = []
  for (const file of files) {
    checkDeadline(deadline)
    if (matches.test(path.posix.basename(file.rel), deadline) || matches.test(file.rel, deadline)) nameHits.push({ path: file.rel, line: 0, text: '' })
  }
  const contentHits = []
  let scannedFiles = 0
  for (const file of files) {
    if (nameHits.length + contentHits.length >= limit) {
      truncated = true
      break
    }
    checkDeadline(deadline)
    if (file.stats.size > LIMITS.searchFileMaxBytes) continue
    let buf
    try {
      buf = await fsp.readFile(path.join(resolved.real, ...file.rel.split('/')))
    } catch {
      continue
    }
    scannedFiles += 1
    if (looksBinary(buf)) continue
    // 超长行（压缩过的 js、base64）只看前 4000 字符，避免正则在一行上耗太久
    const lines = buf.toString('utf8').split(/\r?\n/).map(line => line.length > 4000 ? line.slice(0, 4000) : line)
    for (const i of matches.lines(lines, limit - nameHits.length - contentHits.length, deadline)) {
      contentHits.push({ path: file.rel, line: i + 1, text: truncateLine(lines[i]) })
    }
  }
  const all = [...nameHits, ...contentHits]
  if (all.length > limit) truncated = true
  return { hits: all.slice(0, limit), scannedFiles, truncated }
}

async function statPath(resolved, payload) {
  const rel = normalizeRelativePath(payload.path, true)
  try {
    const { stats } = await resolveInside(resolved, rel)
    return { exists: true, isDir: stats.isDirectory(), size: stats.isDirectory() ? 0 : stats.size, modifiedAt: stats.mtimeMs }
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'not_found') return { exists: false, isDir: false, size: 0, modifiedAt: 0 }
    throw error
  }
}

/** 原样读取（utf8 / base64）。textOnly：文件名必须是纯文本、内容不能像二进制。 */
async function readFile(resolved, payload) {
  const rel = normalizeRelativePath(payload.path, false)
  const encoding = encodingOf(payload.encoding)
  const maxBytes = optionalInt(payload.maxBytes, 'maxBytes', 1, LIMITS.fileMaxBytes, LIMITS.fileMaxBytes)
  const textOnly = optionalBool(payload.textOnly, 'textOnly')
  const target = await resolveInside(resolved, rel)
  if (target.stats.isDirectory()) throw invalid('路径是目录，不是文件')
  if (textOnly && !isPlainTextName(rel)) throw fail('unsupported_format', '不是纯文本文件')
  if (target.stats.size > maxBytes) throw fail('too_large', `文件超过 ${maxBytes} 字节上限`)
  const buf = await readAll(target.real)
  if (buf.length > maxBytes) throw fail('too_large', `文件超过 ${maxBytes} 字节上限`)
  if (textOnly && looksBinary(buf)) throw fail('unsupported_format', '不是纯文本文件')
  return { content: buf.toString(encoding), encoding, sha256: sha256(buf), size: buf.length, modifiedAt: target.stats.mtimeMs }
}

/**
 * 整体写入。expectSha256：null = 只许新建（已存在即 conflict）；字符串 = 当前内容的摘要必须相同。
 * textOnly：只写纯文本文件名、且不覆盖内容像二进制的文件。
 */
async function writeFile(resolved, payload) {
  const rel = normalizeRelativePath(payload.path, false)
  const encoding = encodingOf(payload.encoding)
  if (!('expectSha256' in payload)) throw invalid('必须给 expectSha256（新建写 null）')
  const expected = expectSha(payload.expectSha256, 'expectSha256', { nullable: true })
  const textOnly = optionalBool(payload.textOnly, 'textOnly')
  if (typeof payload.content !== 'string') throw invalid('content 必须是字符串')
  if (textOnly && encoding !== 'utf8') throw invalid('textOnly 写入只接受 utf8')
  const data = Buffer.from(payload.content, encoding)
  if (data.length > LIMITS.fileMaxBytes) throw fail('too_large', '内容超过 25 MiB 上限')
  const target = await resolveWriteTarget(resolved, rel, { textOnly })
  if (target.stats && expected === null) throw fail('conflict', '文件已存在')
  if (!target.stats && expected !== null) throw fail('conflict', '文件已不存在')
  if (target.stats) {
    if (target.stats.size > LIMITS.fileMaxBytes) throw fail('too_large', '现有文件超过 25 MiB 上限')
    const current = await readAll(target.real)
    if (textOnly && looksBinary(current)) throw fail('unsupported_format', '只能修改纯文本文件')
    if (sha256(current) !== expected) throw fail('conflict', '文件在读取后已被修改')
  }
  await atomicWrite(target, data)
  return { sha256: sha256(data), size: data.length, created: target.stats === null }
}

/** 移入系统废纸篓：当前内容必须仍是 expectSha256（用户改过的保留并回 conflict）；不存在回 removed: false。 */
async function removeFile(resolved, payload, trash) {
  const rel = normalizeRelativePath(payload.path, false)
  const expected = expectSha(payload.expectSha256, 'expectSha256', { nullable: false })
  const target = await resolveWriteTarget(resolved, rel, { textOnly: false })
  if (!target.stats) return { removed: false }
  if (target.stats.size > LIMITS.fileMaxBytes || sha256(await readAll(target.real)) !== expected) {
    throw fail('conflict', '本地文件已被修改，保留不删除')
  }
  try {
    await trash(target.real)
  } catch (error) {
    throw fsFailure(error)
  }
  return { removed: true }
}

/** 应用排除规则后的文件数与总字节数。 */
async function indexStats(resolved) {
  let fileCount = 0
  let totalBytes = 0
  let truncated = false
  await walk(resolved, '', Number.POSITIVE_INFINITY, item => {
    if (item.isDir) return true
    if (fileCount >= LIMITS.statsMaxFiles) {
      truncated = true
      return false
    }
    fileCount += 1
    totalBytes += item.stats.size
    return true
  })
  return { fileCount, totalBytes, truncated }
}

/**
 * 同步扫描：每个文件的摘要；超过 25 MiB 的跳过并列在 tooLarge，超过 scanMaxFiles 时截断。
 * cache（路径 → 大小 / 修改时间 / 摘要）就地更新，只保留本次仍存在的文件。
 */
async function scanFiles(resolved, cache) {
  const files = []
  const tooLarge = []
  const seen = new Set()
  let truncated = false
  await walk(resolved, '', Number.POSITIVE_INFINITY, async item => {
    if (item.isDir) return true
    if (item.stats.size > LIMITS.fileMaxBytes) {
      tooLarge.push(item.rel)
      return true
    }
    if (files.length >= LIMITS.scanMaxFiles) {
      truncated = true
      return false
    }
    const cached = cache[item.rel]
    let digest = cached && cached.size === item.stats.size && cached.mtimeMs === item.stats.mtimeMs ? cached.sha256 : ''
    if (!digest) {
      try {
        digest = await hashFile(await fsp.realpath(path.join(resolved.real, ...item.rel.split('/'))))
      } catch {
        return true
      }
      cache[item.rel] = { size: item.stats.size, mtimeMs: item.stats.mtimeMs, sha256: digest }
    }
    seen.add(item.rel)
    files.push({ path: item.rel, sha256: digest, size: item.stats.size, modifiedAt: item.stats.mtimeMs })
    return true
  })
  for (const key of Object.keys(cache)) if (!seen.has(key)) delete cache[key]
  return { files, tooLarge, truncated }
}

/** 文本提取（TextExtract.fromWorkspace）：纯文本原文或 docx / pptx 正文，按 Unicode 字符分页。 */
async function extractFromWorkspace(resolved, payload) {
  const rel = normalizeRelativePath(payload.path, false)
  const offset = optionalInt(payload.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, 0)
  const maxChars = requiredInt(payload.maxChars, 'maxChars', 1, LIMITS.extractMaxChars)
  const deadline = deadlineOf(payload)
  const target = await resolveInside(resolved, rel)
  if (target.stats.isDirectory()) throw invalid('路径是目录，不是文件')
  if (target.stats.size > LIMITS.fileMaxBytes) throw fail('too_large', '文件超过 25 MiB 上限')
  checkDeadline(deadline)
  const buf = await readAll(target.real)
  let extracted
  try {
    extracted = extractText(rel, buf)
  } catch (error) {
    if (error instanceof ExtractError) throw fail(error.kind, error.message)
    throw error
  }
  const chars = Array.from(extracted.text)
  const end = offset + maxChars
  return {
    text: chars.slice(offset, end).join(''),
    offset,
    totalChars: chars.length,
    nextOffset: end < chars.length ? end : -1,
    extracted: extracted.extracted,
    format: extracted.format,
    sha256: sha256(buf),
    size: buf.length,
    modifiedAt: target.stats.mtimeMs,
  }
}

// ─── 网络：签名地址直传 / 下载 ─────────────────────────────────────

async function uploadFile(resolved, payload, deps) {
  const rel = normalizeRelativePath(payload.path, false)
  const expected = expectSha(payload.sha256, 'sha256', { nullable: false })
  const url = checkUrl(payload.url, deps.allowedHosts)
  if (payload.method !== 'POST' && payload.method !== 'PUT') throw invalid('method 只能是 POST 或 PUT')
  const headers = headersOf(payload.headers)
  const form = payload.formFields === undefined || payload.formFields === null ? null : formFieldsOf(payload.formFields)
  if (form && payload.method !== 'POST') throw invalid('表单直传只能用 POST')
  const fileField = form ? (payload.fileField ?? 'file') : null
  if (form && (typeof fileField !== 'string' || !fileField || fileField.length > 256)) throw invalid('fileField 不合法')
  const target = await resolveWriteTarget(resolved, rel, { textOnly: false })
  if (!target.stats) throw fail('not_found', '文件不存在')
  if (target.stats.size > LIMITS.fileMaxBytes) throw fail('too_large', '文件超过 25 MiB 上限')
  const data = await readAll(target.real)
  if (sha256(data) !== expected) throw fail('conflict', '文件在扫描后被修改')
  let body = data
  if (form) {
    body = new FormData()
    for (const [name, value] of Object.entries(form)) body.append(name, value)
    // 对象存储表单直传要求文件是最后一个字段
    body.append(fileField, new Blob([data]), rel.split('/').pop() || 'file')
  }
  let response
  try {
    // 不跟随重定向：白名单主机重定向到别处时，文件不能被转发出去
    response = await deps.fetch(url, { method: payload.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(LIMITS.transferTimeoutMs) })
  } catch {
    throw fail('network', '上传失败：网络错误')
  }
  return { ok: response.ok, status: response.status }
}

async function downloadFile(resolved, payload, deps) {
  const rel = normalizeRelativePath(payload.path, false)
  const digest = expectSha(payload.sha256, 'sha256', { nullable: false })
  if (!('expectSha256' in payload)) throw invalid('必须给 expectSha256（本地不应存在时写 null）')
  const expectedLocal = expectSha(payload.expectSha256, 'expectSha256', { nullable: true })
  const url = checkUrl(payload.url, deps.allowedHosts)
  const headers = headersOf(payload.headers)
  let response
  try {
    response = await deps.fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(LIMITS.transferTimeoutMs) })
  } catch {
    throw fail('network', '下载失败：网络错误')
  }
  if (!response.ok) throw fail('network', `下载失败（${response.status}）`)
  if (Number(response.headers.get('content-length') ?? '0') > LIMITS.fileMaxBytes) throw fail('too_large', '文件超过 25 MiB 上限')
  const data = Buffer.from(await response.arrayBuffer())
  if (data.length > LIMITS.fileMaxBytes) throw fail('too_large', '文件超过 25 MiB 上限')
  if (sha256(data) !== digest) throw fail('conflict', '下载的内容与期望摘要不符')
  const target = await resolveWriteTarget(resolved, rel, { textOnly: false })
  const current = target.stats ? sha256(await readAll(target.real)) : null
  if (current !== expectedLocal) throw fail('conflict', '本地文件在同步期间被修改')
  await atomicWrite(target, data)
  return { sha256: digest, size: data.length }
}

// ─── 脚本 ─────────────────────────────────────────────────────

const SCRIPT_EXTENSIONS = { python: ['.py'], node: ['.js', '.mjs', '.cjs'], shell: ['.sh', '.zsh', '.ps1'] }

/** 解释器与参数；扩展名与解释器、平台不符时报 invalid_argument。node 由调用方用 Electron 的 utilityProcess 跑。 */
function scriptCommand(interpreter, script, platform) {
  const extensions = SCRIPT_EXTENSIONS[interpreter]
  if (!extensions) throw invalid('interpreter 只能是 python / node / shell')
  const ext = path.extname(script).toLowerCase()
  if (!extensions.includes(ext)) throw invalid(`${interpreter} 不能运行 ${ext || '无扩展名'} 文件`)
  if (interpreter === 'python') return { command: platform === 'win32' ? 'python' : 'python3', args: [script], env: { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } }
  if (interpreter === 'node') return { command: null, args: [script], env: {} }
  if (ext === '.ps1') {
    if (platform !== 'win32') throw invalid('PowerShell 脚本只能在 Windows 上运行')
    return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], env: {} }
  }
  if (platform === 'win32') throw invalid('Windows 上请使用 .ps1 脚本')
  return { command: ext === '.zsh' ? '/bin/zsh' : '/bin/bash', args: [script], env: {} }
}

/** 图形界面启动的 macOS 应用 PATH 很短，补上 Homebrew 等常见位置；去掉 Electron / Node 的调试变量。 */
function scriptEnv(base, extra, platform) {
  const env = {}
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS' || key === 'NODE_PATH') continue
    env[key] = value
  }
  if (platform !== 'win32') {
    const known = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    const current = (env.PATH ?? '').split(':').filter(Boolean)
    env.PATH = [...new Set([...current, ...known])].join(':')
  }
  return { ...env, ...extra }
}

class OutputBuffer {
  constructor() {
    this.chunks = []
    this.size = 0
    this.truncated = false
  }
  push(chunk) {
    const room = LIMITS.scriptOutputMaxBytes - this.size
    if (room <= 0) {
      this.truncated = true
      return
    }
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk
    if (kept.length < chunk.length) this.truncated = true
    this.chunks.push(kept)
    this.size += kept.length
  }
  text() {
    // 截断可能切在多字节字符中间：TextDecoder 非 fatal 模式会补替换符。
    return new TextDecoder('utf-8').decode(Buffer.concat(this.chunks))
  }
}

/**
 * 运行脚本，结束后一次性回结果。grant.scriptsAllowed 必须已经由用户在本机确认框里打开。
 * 超时或取消先 SIGTERM（posix 上是整个进程组），scriptKillGraceMs 后 SIGKILL；两路输出各最多 64 KiB。
 */
async function runScript(grant, resolved, payload, deps) {
  if (!grant.scriptsAllowed) throw fail('scripts_disabled', '这台电脑没有允许在这个工作区运行脚本')
  const rel = normalizeRelativePath(payload.script, false)
  const args = payload.args
  if (!Array.isArray(args) || args.length > LIMITS.scriptMaxArgs
    || args.some(arg => typeof arg !== 'string' || arg.length > LIMITS.scriptArgMaxLength || arg.includes('\0'))) {
    throw invalid('脚本参数不合法')
  }
  const timeoutMs = requiredInt(payload.timeoutMs, 'timeoutMs', 1, LIMITS.maxTimeoutMs)
  const target = await resolveWriteTarget(resolved, rel, { textOnly: false })
  if (!target.stats) throw fail('not_found', '脚本文件不存在')
  const platform = deps.platform ?? process.platform
  const { command, args: baseArgs, env } = scriptCommand(payload.interpreter, target.real, platform)
  const options = { cwd: resolved.real, env: scriptEnv(deps.env ?? process.env, env, platform) }
  const started = Date.now()
  return new Promise((resolve, reject) => {
    let child
    try {
      child = command === null
        ? deps.forkNode(target.real, args, options)
        : (deps.spawn ?? nodeSpawn)(command, [...baseArgs, ...args], {
          ...options, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true, detached: platform !== 'win32',
        })
    } catch {
      reject(fail('internal', '无法启动脚本'))
      return
    }
    const stdout = new OutputBuffer()
    const stderr = new OutputBuffer()
    // 结束 = 进程退出且两路输出读完；后台子进程攥着管道不放时，退出后最多再等 2 秒。
    let openStreams = 0
    let exitCode = null
    let exited = false
    let drainTimer = null
    const finishIfDrained = () => { if (exited && openStreams === 0) finish() }
    for (const [stream, buffer] of [[child.stdout, stdout], [child.stderr, stderr]]) {
      if (!stream) continue
      openStreams += 1
      let open = true
      const closed = () => { if (open) { open = false; openStreams -= 1; finishIfDrained() } }
      stream.on('data', chunk => buffer.push(Buffer.from(chunk)))
      stream.on('end', closed)
      stream.on('close', closed)
      stream.on('error', closed)
    }
    let timedOut = false
    let cancelled = false
    let settled = false
    let killTimer = null
    const signal = name => {
      try {
        if (command !== null && platform !== 'win32' && child.pid) process.kill(-child.pid, name)
        else if (child.pid) process.kill(child.pid, name)
        else child.kill(name)
      } catch { /* 已退出 */ }
    }
    const kill = () => {
      signal('SIGTERM')
      killTimer = setTimeout(() => signal('SIGKILL'), LIMITS.scriptKillGraceMs)
    }
    const timer = setTimeout(() => { timedOut = true; kill() }, timeoutMs)
    const onAbort = () => { cancelled = true; kill() }
    deps.signal?.addEventListener('abort', onAbort, { once: true })
    const done = () => {
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      if (drainTimer) clearTimeout(drainTimer)
      deps.signal?.removeEventListener('abort', onAbort)
    }
    function finish() {
      if (settled) return
      done()
      if (cancelled) {
        reject(fail('cancelled', '已取消'))
        return
      }
      resolve({
        exitCode: typeof exitCode === 'number' ? exitCode : -1,
        stdout: stdout.text(), stderr: stderr.text(), truncated: stdout.truncated || stderr.truncated,
        timedOut, durationMs: Date.now() - started,
      })
    }
    child.on('error', error => {
      if (settled) return
      done()
      reject(error && error.code === 'ENOENT'
        ? fail('invalid_argument', `找不到解释器 ${path.basename(command ?? 'node')}，请先在这台电脑上安装`)
        : fail('internal', '无法启动脚本'))
    })
    // spawn 出来的子进程与 Electron 的 utilityProcess 都有 'exit'（utilityProcess 没有 'close'）
    child.on('exit', code => {
      if (exited) return
      exited = true
      exitCode = code
      drainTimer = setTimeout(finish, 2000)
      finishIfDrained()
    })
  })
}

// ─── 授权记录（userData/appshell-workspaces/） ───────────────────────────

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'))
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error instanceof SyntaxError)) return null
    throw error
  }
}

async function writeJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fsp.writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 })
  await fsp.rename(temporary, file)
}

/** 展示用设备名：主机名去掉 macOS 的 .local 后缀；取不到时用平台名。 */
function defaultDeviceName(hostname, platform) {
  const name = hostname.replace(/\.local$/i, '').trim()
  if (name) return name.slice(0, 128)
  return platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows PC' : 'Linux PC'
}

const LEGACY_TAG = /^[A-Za-z0-9_-]{1,128}$/

/**
 * 首次启用时从旧版外壳扩展的记录迁移（配置 workspace.legacyImport，没有就是 null）。格式见 docs/config.md：
 * grantsFile `{ bindings: { <tag>: { root, ignoreRules?, scriptsAllowed?, boundAt? } } }`、
 * identityFile `{ deviceId }`、stateFile（含 {tag}）的内容原样成为该工作区的 state。旧文件保留不删（回退旧版仍可用）。
 */
async function importLegacy(data, legacy, userDataDir, statePath) {
  const inUserData = rel => path.join(userDataDir, ...rel.split('/'))
  if (legacy.identityFile) {
    const identity = await readJson(inUserData(legacy.identityFile)).catch(() => null)
    if (identity && typeof identity.deviceId === 'string' && UUID.test(identity.deviceId)) data.deviceId = identity.deviceId
  }
  const grants = await readJson(inUserData(legacy.grantsFile)).catch(() => null)
  const bindings = grants && grants.bindings && typeof grants.bindings === 'object' ? grants.bindings : {}
  let count = 0
  for (const [tag, value] of Object.entries(bindings)) {
    if (count >= LIMITS.workspacesMax) break
    if (!LEGACY_TAG.test(tag) || !value || typeof value.root !== 'string' || !path.isAbsolute(value.root)) continue
    const id = crypto.randomUUID()
    data.workspaces[id] = {
      root: path.resolve(value.root),
      tag,
      ignore: cleanIgnoreRules(Array.isArray(value.ignoreRules) ? value.ignoreRules : []),
      scriptsAllowed: value.scriptsAllowed === true,
      createdAt: typeof value.boundAt === 'number' && Number.isFinite(value.boundAt) ? value.boundAt : Date.now(),
    }
    count += 1
    if (legacy.stateFile) {
      const file = inUserData(legacy.stateFile.replace('{tag}', tag))
      const stat = await fsp.stat(file).catch(() => null)
      if (stat && stat.size <= LIMITS.stateMaxBytes) {
        const state = await readJson(file).catch(() => null)
        if (state !== null) await writeJson(statePath(id), state)
      }
    }
  }
  data.legacyImport = { at: Date.now(), workspaces: count }
}

function createStore({ userDataDir, legacyImport }) {
  const dir = path.join(userDataDir, 'appshell-workspaces')
  const file = path.join(dir, 'workspaces.json')
  const statePath = id => path.join(dir, 'state', `${id}.json`)
  const hashesPath = id => path.join(dir, 'hashes', `${id}.json`)
  let cache = null
  let queue = Promise.resolve()
  // 串行化：两个调用同时改记录时，后一个必须看到前一个的结果
  const serial = run => {
    const next = queue.then(run, run)
    queue = next.catch(() => undefined)
    return next
  }

  const load = async () => {
    if (cache) return cache
    const stored = await readJson(file)
    if (stored && stored.version === 1 && typeof stored.deviceId === 'string' && stored.workspaces && typeof stored.workspaces === 'object') {
      const workspaces = {}
      for (const [id, value] of Object.entries(stored.workspaces)) {
        if (!UUID.test(id) || !value || typeof value.root !== 'string' || !path.isAbsolute(value.root)) continue
        workspaces[id] = {
          root: value.root,
          tag: typeof value.tag === 'string' ? value.tag : null,
          ignore: cleanIgnoreRules(Array.isArray(value.ignore) ? value.ignore : []),
          scriptsAllowed: value.scriptsAllowed === true,
          createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
        }
      }
      cache = { ...stored, workspaces }
      return cache
    }
    if (fs.existsSync(file)) {
      // 坏文件留个备份再重建，不静默覆盖
      await fsp.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
    }
    const fresh = { version: 1, deviceId: crypto.randomUUID(), workspaces: {}, legacyImport: null }
    if (legacyImport && !stored) await importLegacy(fresh, legacyImport, userDataDir, statePath)
    await writeJson(file, fresh)
    cache = fresh
    return cache
  }

  const save = async () => writeJson(file, cache)

  return {
    statePath,
    hashesPath,
    read: run => serial(async () => run(await load())),
    update: run => serial(async () => {
      const data = await load()
      const result = await run(data)
      await save()
      return result
    }),
  }
}

function infoOf(id, grant) {
  return {
    workspaceId: id,
    name: path.basename(grant.root) || grant.root,
    tag: grant.tag,
    ignore: [...grant.ignore],
    scriptsAllowed: grant.scriptsAllowed,
    createdAt: grant.createdAt,
  }
}

// ─── 装配 ─────────────────────────────────────────────────────

/**
 * @param {{
 *   userDataDir: string,
 *   config: { allowedHosts: string[], defaultIgnore: string[], legacyImport: null | { grantsFile: string, identityFile: string | null, stateFile: string | null } },
 *   textExtract: boolean,
 *   pickFolder: (options: { title: string | null }) => Promise<string | null>,
 *   confirm: (options: { message: string, detail: string, confirmLabel: string }) => Promise<boolean>,
 *   trash: (absolute: string) => Promise<void>,
 *   fetch: typeof fetch,
 *   forkNode: (script: string, args: string[], options: { cwd: string, env: Record<string, string> }) => import('node:child_process').ChildProcess,
 *   hostname?: () => string,
 *   platform?: NodeJS.Platform,
 *   spawn?: typeof import('node:child_process').spawn,
 * }} deps
 */
function createWorkspace(deps) {
  const store = createStore({ userDataDir: deps.userDataDir, legacyImport: deps.config.legacyImport })
  const defaultIgnore = cleanIgnoreRules(deps.config.defaultIgnore)
  const allowedHosts = deps.config.allowedHosts
  /** 正在运行的脚本：runId → { workspaceId, controller }。 */
  const running = new Map()
  let picking = false

  const grantOf = async payload => {
    const id = workspaceIdOf(record(payload, '参数'))
    const grant = await store.read(data => data.workspaces[id])
    if (!grant) throw fail('unknown_workspace', '没有这个工作区（未授权或已释放）')
    return { id, grant: { ...grant, ignore: [...grant.ignore] } }
  }
  const withRoot = async (payload, run) => {
    const { id, grant } = await grantOf(payload)
    return run(await resolveRoot(grant, defaultIgnore), grant, id)
  }
  const updateGrant = (id, change) => store.update(data => {
    const grant = data.workspaces[id]
    if (!grant) throw fail('unknown_workspace', '没有这个工作区（未授权或已释放）')
    change(grant)
    return infoOf(id, grant)
  })

  const api = {
    async identity() {
      const deviceId = await store.read(data => data.deviceId)
      return { deviceId, deviceName: defaultDeviceName((deps.hostname ?? os.hostname)(), deps.platform ?? process.platform) }
    },

    async pick(payload = {}) {
      record(payload, '参数')
      const tag = tagOf(payload.tag)
      const ignore = ignoreOf(payload.ignore)
      if (payload.title !== undefined && (typeof payload.title !== 'string' || payload.title.length > 120)) throw invalid('title 最多 120 个字符')
      if (picking) throw fail('busy', '目录选择框已经打开')
      picking = true
      let picked
      try {
        picked = await deps.pickFolder({ title: payload.title ?? null })
      } finally {
        picking = false
      }
      if (!picked) return { workspace: null }
      const stats = await fsp.stat(picked).catch(() => null)
      if (!stats || !stats.isDirectory()) throw fail('unavailable', '选择的文件夹无法访问')
      return {
        workspace: await store.update(data => {
          if (Object.keys(data.workspaces).length >= LIMITS.workspacesMax) throw invalid(`最多 ${LIMITS.workspacesMax} 个工作区`)
          const id = crypto.randomUUID()
          data.workspaces[id] = { root: path.resolve(picked), tag, ignore, scriptsAllowed: false, createdAt: Date.now() }
          return infoOf(id, data.workspaces[id])
        }),
      }
    },

    async list() {
      return { workspaces: await store.read(data => Object.entries(data.workspaces).map(([id, grant]) => infoOf(id, grant))) }
    },

    async release(payload) {
      const id = workspaceIdOf(record(payload, '参数'))
      for (const [runId, run] of running) if (run.workspaceId === id) { run.controller.abort(); running.delete(runId) }
      const released = await store.update(data => {
        if (!data.workspaces[id]) return false
        delete data.workspaces[id]
        return true
      })
      await fsp.rm(store.statePath(id), { force: true })
      await fsp.rm(store.hashesPath(id), { force: true })
      return { released }
    },

    async setTag(payload) {
      const id = workspaceIdOf(record(payload, '参数'))
      if (!('tag' in payload)) throw invalid('必须给 tag（清除写 null）')
      const tag = tagOf(payload.tag)
      return { workspace: await updateGrant(id, grant => { grant.tag = tag }) }
    },

    async setIgnore(payload) {
      const id = workspaceIdOf(record(payload, '参数'))
      if (!Array.isArray(payload.rules)) throw invalid('rules 必须是字符串数组')
      const rules = ignoreOf(payload.rules)
      return { workspace: await updateGrant(id, grant => { grant.ignore = rules }) }
    },

    /** 打开要用户在本机确认（网页不能静默打开）；关闭不需要确认。 */
    async setScriptsAllowed(payload) {
      const { id, grant } = await grantOf(payload)
      if (typeof payload.allowed !== 'boolean') throw invalid('allowed 必须是布尔')
      if (payload.allowed && !grant.scriptsAllowed) {
        const name = path.basename(grant.root) || grant.root
        const ok = await deps.confirm({
          message: `允许在「${name}」里运行脚本？`,
          detail: '开启后，这个应用可以在这台电脑上运行该文件夹里的 Python、Node 或 Shell 脚本，脚本拥有与你相同的权限。只在信任这个文件夹的内容时开启，可以随时关闭。',
          confirmLabel: '允许运行',
        })
        if (!ok) return { workspace: infoOf(id, grant) }
      }
      if (!payload.allowed) for (const [runId, run] of running) if (run.workspaceId === id) { run.controller.abort(); running.delete(runId) }
      return { workspace: await updateGrant(id, current => { current.scriptsAllowed = payload.allowed }) }
    },

    async getState(payload) {
      const { id } = await grantOf(payload)
      return { state: await readJson(store.statePath(id)) }
    },

    async setState(payload) {
      const { id } = await grantOf(payload)
      if (!('state' in payload)) throw invalid('必须给 state（清除写 null）')
      if (payload.state === null) {
        await fsp.rm(store.statePath(id), { force: true })
        return {}
      }
      const text = JSON.stringify(payload.state)
      if (text === undefined || Buffer.byteLength(text) > LIMITS.stateMaxBytes) throw fail('too_large', 'state 超过 16 MiB 上限')
      await store.read(async data => {
        // 与 release 串行：已释放的工作区不再写回状态
        if (!data.workspaces[id]) throw fail('unknown_workspace', '没有这个工作区（未授权或已释放）')
        await writeJson(store.statePath(id), payload.state)
      })
      return {}
    },

    stat: payload => withRoot(payload, resolved => statPath(resolved, payload)),
    files: payload => withRoot(payload, resolved => listFiles(resolved, payload)),
    search: payload => withRoot(payload, resolved => searchFiles(resolved, payload)),
    read: payload => withRoot(payload, resolved => readFile(resolved, payload)),
    write: payload => withRoot(payload, resolved => writeFile(resolved, payload)),
    remove: payload => withRoot(payload, resolved => removeFile(resolved, payload, deps.trash)),
    stats: payload => withRoot(payload, resolved => indexStats(resolved)),

    scan: payload => withRoot(payload, async (resolved, _grant, id) => {
      const stored = await readJson(store.hashesPath(id)).catch(() => null)
      const cache = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
      const result = await scanFiles(resolved, cache)
      await writeJson(store.hashesPath(id), cache)
      return result
    }),

    upload: payload => withRoot(payload, resolved => uploadFile(resolved, payload, { allowedHosts, fetch: deps.fetch })),
    download: payload => withRoot(payload, resolved => downloadFile(resolved, payload, { allowedHosts, fetch: deps.fetch })),

    async run(payload) {
      const { id, grant } = await grantOf(payload)
      if (typeof payload.runId !== 'string' || !RUN_ID.test(payload.runId)) throw invalid('runId 是 1–128 个字母、数字或 _.:-')
      if (running.has(payload.runId)) throw invalid('runId 已在运行')
      if (running.size >= LIMITS.scriptMaxConcurrent) throw fail('busy', `最多同时运行 ${LIMITS.scriptMaxConcurrent} 个脚本`)
      const resolved = await resolveRoot(grant, defaultIgnore)
      const controller = new AbortController()
      running.set(payload.runId, { workspaceId: id, controller })
      try {
        return await runScript(grant, resolved, payload, { ...deps, signal: controller.signal })
      } finally {
        if (running.get(payload.runId)?.controller === controller) running.delete(payload.runId)
      }
    },

    async cancel(payload) {
      const runId = record(payload, '参数').runId
      const run = typeof runId === 'string' ? running.get(runId) : undefined
      run?.controller.abort()
      return { cancelled: Boolean(run) }
    },

    extract: payload => withRoot(payload, resolved => extractFromWorkspace(resolved, payload)),
  }

  return {
    ...api,
    /** 应用退出时终止还在跑的脚本。 */
    stop() {
      for (const run of running.values()) run.controller.abort()
      running.clear()
    },
    register(guard) {
      for (const name of ['identity', 'pick', 'list', 'release', 'setTag', 'setIgnore', 'setScriptsAllowed', 'getState', 'setState',
        'stat', 'files', 'search', 'read', 'write', 'remove', 'stats', 'scan', 'upload', 'download', 'run', 'cancel']) {
        guard.handle(`appshell:workspace:${name}`, payload => api[name](payload))
      }
      if (deps.textExtract) guard.handle('appshell:textExtract:fromWorkspace', payload => api.extract(payload))
    },
  }
}

module.exports = {
  LIMITS, WorkspaceError, createWorkspace, isWithinRoot, normalizeRelativePath, compileIgnoreRules, compileSearchGlob,
  isIgnoredPath, cleanIgnoreRules, checkUrl, scriptCommand, defaultDeviceName,
}
