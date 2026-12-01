'use strict'
// 通用能力组 secureStorage（桌面）：Electron safeStorage + userData/secure-storage.json。
// 值一律以 safeStorage 密文落盘，绝不写明文，也不退化成 base64：
// 系统加密不可用（或 Linux 后端是 basic_text）时拒绝写入，读旧版 base64 条目也不当作安全数据返回，
// 只允许 remove / clear 清掉旧条目。文档里注明这不是跨平台的硬件加密。

const fs = require('node:fs')
const path = require('node:path')

function fail(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  throw error
}

function keyOf(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) fail('INVALID_ARGUMENT', 'key 必须是 1~128 个字符')
  return value
}

/**
 * @param {{ electron: typeof import('electron'), userDataDir: string }} deps
 */
function createSecureStorage(deps) {
  const { safeStorage } = deps.electron
  const file = path.join(deps.userDataDir, 'secure-storage.json')

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      return parsed && typeof parsed.entries === 'object' && parsed.entries !== null ? parsed.entries : {}
    } catch {
      // 文件不存在或损坏：按空存储开始，等下一次写入时重建
      return {}
    }
  }

  let entries = load()

  function encryptionAvailable() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false
      // Linux 上 isEncryptionAvailable 可能为 true，但后端仍是 basic_text（只是混淆，不是加密）。
      if (typeof safeStorage.getSelectedStorageBackend === 'function' &&
          safeStorage.getSelectedStorageBackend() === 'basic_text') return false
      return true
    } catch {
      return false
    }
  }

  function requireEncryption() {
    if (!encryptionAvailable()) {
      fail('FAILED', '系统安全存储不可用（safeStorage 不可用或后端为 basic_text），拒绝以 base64 降级保存')
    }
  }

  function decode(entry) {
    return safeStorage.decryptString(Buffer.from(String(entry.data ?? ''), 'base64'))
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2) + '\n')
    fs.renameSync(tmp, file)
  }

  return {
    register(guard) {
      guard.handle('appshell:secureStorage:get', async ({ key }) => {
        const entry = entries[keyOf(key)]
        if (!entry) return { value: null }
        // 旧版降级写入的 base64 条目不是安全数据：不返回内容，只允许 remove / clear 清除。
        if (entry.mode !== 'enc') {
          fail('FAILED', '该条目是旧版未加密（base64）存储，不再作为安全数据返回；可用 remove / clear 清除后重设')
        }
        try {
          return { value: decode(entry) }
        } catch (error) {
          fail('FAILED', `无法解密保存的值：${String(error?.message ?? error)}`)
        }
      })
      guard.handle('appshell:secureStorage:set', async ({ key, value }) => {
        const id = keyOf(key)
        if (typeof value !== 'string') fail('INVALID_ARGUMENT', 'value 必须是字符串')
        requireEncryption()
        let data
        try {
          data = safeStorage.encryptString(value).toString('base64')
        } catch (error) {
          fail('FAILED', `加密失败：${String(error?.message ?? error)}`)
        }
        entries[id] = { mode: 'enc', data }
        persist()
        return { ok: true }
      })
      guard.handle('appshell:secureStorage:remove', async ({ key }) => {
        delete entries[keyOf(key)]
        persist()
        return { ok: true }
      })
      guard.handle('appshell:secureStorage:clear', async () => {
        entries = {}
        persist()
        return { ok: true }
      })
    },
  }
}

module.exports = { createSecureStorage }
