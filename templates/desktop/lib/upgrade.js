'use strict'
// 升级与换环境时的本地数据处理（主进程，本地站点启动之前跑）：
//   - adoptLegacySitePort：从非 app-shell 外壳升级来的应用，接过旧外壳记下的本地站点端口（desktop.legacySitePortFile）
//   - resetSessionIfEnvironmentChanged：macOS 覆盖安装时按安装收据判断，换了后端环境就清会话数据（desktop.installReceipt）
// 两件事都必须早于本地站点写启动口令 cookie：清会话数据会把 cookie 一起清掉；换端口会让页面落到另一个 origin。

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const SITE_PORT_FILENAME = 'appshell-site-port'

/**
 * Chromium 的 localStorage / IndexedDB 按 origin（含端口）隔离：登录态、本地数据都挂在
 * http://127.0.0.1:<端口> 上。旧外壳把端口记在别的文件名里，不接过来的话升级后换了端口，
 * 用户看到的是被登出、本地数据全没了。旧文件改名 .migrated，只迁一次。
 * @returns {number | null} 接过来的端口
 */
function adoptLegacySitePort(userDataDir, legacyFile) {
  const legacy = path.join(userDataDir, legacyFile)
  try {
    const port = Number(fs.readFileSync(legacy, 'utf8'))
    const valid = Number.isInteger(port) && port >= 1024 && port <= 65535
    if (valid) fs.writeFileSync(path.join(userDataDir, SITE_PORT_FILENAME), String(port), 'utf8')
    fs.renameSync(legacy, `${legacy}.migrated`)
    return valid ? port : null
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

/** 安装身份：可执行文件的设备号、inode、纳秒级时间与大小。秒级精度下同一秒内的覆盖安装会被判成「没变」。 */
function installationIdentity(executablePath) {
  const stats = fs.statSync(executablePath, { bigint: true })
  return {
    device: String(stats.dev),
    inode: String(stats.ino),
    birthtimeNs: String(stats.birthtimeNs),
    mtimeNs: String(stats.mtimeNs),
    size: String(stats.size),
  }
}

function sameIdentity(left, right) {
  if (!left || !right) return false
  return ['device', 'inode', 'birthtimeNs', 'mtimeNs', 'size'].every(key => left[key] === right[key])
}

/**
 * 后端环境指纹。第四项是 旧版收据的 tls_servername（各环境一直是空串），留着这个位置，
 * 旧安装包写下的收据才与这里算的一致——否则升级会被当成换环境，把登录态清掉。
 */
function environmentFingerprint({ publicOrigin, apiTarget, apiPath }) {
  return JSON.stringify([publicOrigin, apiTarget, apiPath, ''])
}

async function readReceipt(receiptPath) {
  try {
    return JSON.parse(await fsp.readFile(receiptPath, 'utf8'))
  } catch (error) {
    // 没有收据、损坏的收据都不能证明环境一致；其余 IO 错误照抛
    if ((error && error.code === 'ENOENT') || error instanceof SyntaxError) return null
    throw error
  }
}

async function writeReceipt(receiptPath, receipt) {
  await fsp.mkdir(path.dirname(receiptPath), { recursive: true })
  // 先写临时文件再改名：中途断电不会留下半截收据（那会让下次启动白清一次登录态）
  const temporary = `${receiptPath}.${process.pid}.tmp`
  await fsp.writeFile(temporary, JSON.stringify(receipt), 'utf8')
  await fsp.rename(temporary, receiptPath)
}

/**
 * macOS 覆盖安装：换了后端环境 → 清会话数据（登录态、本地存储，避免把一个环境的凭证与待传数据带到另一个环境）；
 * 只换了安装包 → 只清 HTTP 缓存。只在 macOS 打出来的包里做（开发态与其他系统不查）。
 * @returns {Promise<boolean>} 是否清过会话数据
 */
async function resetSessionIfEnvironmentChanged({ platform, isPackaged, receiptPath, executablePath, environment, session }) {
  if (platform !== 'darwin' || !isPackaged) return false
  const current = installationIdentity(executablePath)
  const previous = await readReceipt(receiptPath)
  const fingerprint = environmentFingerprint(environment)
  const reset = previous?.environment !== fingerprint
  if (reset) await session.clearStorageData()
  if (reset || !sameIdentity(previous, current)) await session.clearCache()
  await writeReceipt(receiptPath, { ...current, environment: fingerprint })
  return reset
}

module.exports = { adoptLegacySitePort, resetSessionIfEnvironmentChanged, environmentFingerprint, installationIdentity, SITE_PORT_FILENAME }
