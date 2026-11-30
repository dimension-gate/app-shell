'use strict'
// 文件文本提取（能力组 textExtract 的实现，也给 workspace 的搜索 / 写入判断用）：
// 纯文本按 UTF-8，docx / pptx 解 zip 取 XML 里的文字。
//
// 不引依赖：主进程只用 node 自带模块。docx 和 pptx 是 zip 包，取正文只需要 zip 中央目录 + inflateRaw。
// PDF、xlsx 没有轻量办法，明确回 unsupported_format（不做假实现）。

const zlib = require('node:zlib')

class ExtractError extends Error {
  /** @param {'unsupported_format' | 'too_large'} kind */
  constructor(kind, message) {
    super(message)
    this.name = 'ExtractError'
    this.kind = kind
  }
}

/** 解压后单个条目的上限：防 zip 炸弹。正文 XML 远小于这个数。 */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_INFLATED = 128 * 1024 * 1024

function findEndOfCentralDirectory(buf) {
  // EOCD 至少 22 字节，注释最长 65535
  const min = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

/** 列出 zip 中央目录。不支持 zip64 与加密：遇到即视为格式不支持。 */
function readZipEntries(buf) {
  const eocd = findEndOfCentralDirectory(buf)
  if (eocd < 0) throw new ExtractError('unsupported_format', '文件不是有效的 Office 文档')
  const count = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdOffset === 0xffffffff || count === 0xffff) throw new ExtractError('unsupported_format', '暂不支持该文档格式')
  const entries = []
  let p = cdOffset
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new ExtractError('unsupported_format', '文件不是有效的 Office 文档')
    }
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compressedSize = buf.readUInt32LE(p + 20)
    const uncompressedSize = buf.readUInt32LE(p + 24)
    const nameLength = buf.readUInt16LE(p + 28)
    const extraLength = buf.readUInt16LE(p + 30)
    const commentLength = buf.readUInt16LE(p + 32)
    const localHeaderOffset = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLength)
    if (flags & 0x1) throw new ExtractError('unsupported_format', '文档已加密，无法读取')
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset })
    p += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function readZipEntry(buf, entry) {
  const p = entry.localHeaderOffset
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== 0x04034b50) {
    throw new ExtractError('unsupported_format', '文件不是有效的 Office 文档')
  }
  const nameLength = buf.readUInt16LE(p + 26)
  const extraLength = buf.readUInt16LE(p + 28)
  const start = p + 30 + nameLength + extraLength
  const data = buf.subarray(start, start + entry.compressedSize)
  if (entry.uncompressedSize > MAX_ENTRY_BYTES) throw new ExtractError('too_large', '文档内容过大')
  if (entry.method === 0) return Buffer.from(data)
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES })
    } catch {
      throw new ExtractError('unsupported_format', '文档内容损坏，无法读取')
    }
  }
  throw new ExtractError('unsupported_format', '暂不支持该文档的压缩方式')
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return XML_ENTITIES[body.toLowerCase()] ?? match
  })
}

/**
 * WordprocessingML / DrawingML 正文：段落（w:p / a:p）一行，文字在 w:t / a:t，
 * 制表符与换行（w:tab、w:br / a:br）保留。其余标签全部丢弃。
 */
function ooxmlText(xml, prefix) {
  const paragraphs = []
  const paragraphRe = new RegExp(`<${prefix}:p[\\s>][\\s\\S]*?</${prefix}:p>|<${prefix}:p/>`, 'g')
  const tokenRe = new RegExp(`<${prefix}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${prefix}:t>|<${prefix}:tab\\s*/>|<${prefix}:br\\s*/>`, 'g')
  for (const paragraph of xml.match(paragraphRe) ?? []) {
    let line = ''
    for (const token of paragraph.matchAll(tokenRe)) {
      if (token[1] !== undefined) line += decodeXmlEntities(token[1])
      else if (token[0].includes(':tab')) line += '\t'
      else line += '\n'
    }
    paragraphs.push(line)
  }
  return paragraphs.join('\n')
}

function extractDocxText(buf) {
  const entries = readZipEntries(buf)
  const document = entries.find(entry => entry.name === 'word/document.xml')
  if (!document) throw new ExtractError('unsupported_format', '文件不是有效的 Word 文档')
  return ooxmlText(readZipEntry(buf, document).toString('utf8'), 'w')
}

function slideNumber(name) {
  const match = /slide(\d+)\.xml$/.exec(name)
  return match ? Number(match[1]) : 0
}

/** 按幻灯片编号排序，每页前加「--- 第 N 页 ---」分隔。 */
function extractPptxText(buf) {
  const entries = readZipEntries(buf)
  const slides = entries
    .filter(entry => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name))
    .sort((a, b) => slideNumber(a.name) - slideNumber(b.name))
  if (slides.length === 0) throw new ExtractError('unsupported_format', '文件不是有效的演示文稿')
  let total = 0
  return slides.map(entry => {
    total += entry.uncompressedSize
    if (total > MAX_TOTAL_INFLATED) throw new ExtractError('too_large', '文档内容过大')
    const text = ooxmlText(readZipEntry(buf, entry).toString('utf8'), 'a').trim()
    return `--- 第 ${slideNumber(entry.name)} 页 ---\n${text}`
  }).join('\n\n')
}

/** 前 8 KiB 里有 NUL 就当二进制。UTF-16 文本也会被判成二进制。 */
function looksBinary(buf) {
  const end = Math.min(buf.length, 8192)
  for (let i = 0; i < end; i++) if (buf[i] === 0) return true
  return false
}

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'heic', 'tif', 'tiff', 'psd',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar', 'dmg', 'iso', 'exe', 'dll', 'so', 'dylib', 'bin', 'class', 'jar', 'wasm',
  'mp3', 'mp4', 'm4a', 'wav', 'flac', 'ogg', 'mov', 'avi', 'mkv', 'webm',
  'doc', 'xls', 'xlsx', 'ppt', 'key', 'pages', 'numbers', 'sqlite', 'db', 'ttf', 'otf', 'woff', 'woff2',
])

function fileExtension(name) {
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

/** 能当纯文本整体写入 / 按文本修改的文件名：不是 Office / PDF 与已知二进制格式。 */
function isPlainTextName(name) {
  const ext = fileExtension(name)
  return ext !== 'docx' && ext !== 'pptx' && ext !== 'pdf' && !BINARY_EXTENSIONS.has(ext)
}

/**
 * 文件文本；format 是 'text' | 'docx' | 'pptx'，extracted 表示从 Office 文档提取而非原文。
 * 无法提取时抛 ExtractError。
 */
function extractText(name, buf) {
  const ext = fileExtension(name)
  if (ext === 'docx') return { text: extractDocxText(buf), extracted: true, format: 'docx' }
  if (ext === 'pptx') return { text: extractPptxText(buf), extracted: true, format: 'pptx' }
  if (ext === 'pdf') throw new ExtractError('unsupported_format', '暂不支持读取 PDF 正文')
  if (BINARY_EXTENSIONS.has(ext) || looksBinary(buf)) throw new ExtractError('unsupported_format', '无法读取该文件的文本内容')
  // 去掉 UTF-8 BOM
  const text = buf.toString('utf8')
  return { text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, extracted: false, format: 'text' }
}

module.exports = {
  ExtractError, extractText, extractDocxText, extractPptxText, ooxmlText, readZipEntries, readZipEntry,
  decodeXmlEntities, looksBinary, isPlainTextName, fileExtension,
}
