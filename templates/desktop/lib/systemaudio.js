'use strict'
// SystemAudio（桌面，macOS 14.2+）：系统内声（会议里对方的声音）采集，与 Android 的 SystemAudio 同名同形：
//   start({ sessionId }) → { started, reason? }；stop({ sessionId })；acknowledge({ sessionId, sequence })（桌面无背压，空操作）
//   事件 'data' { sessionId, pcm: base64（16 kHz 单声道 s16le），sequence }、'error' { sessionId, reason }
//
// 采集用随包的 audiotee（Core Audio process tap 小程序，PCM 从 stdout 出来；见 desktop.mjs 打包进 bin/）。
//
// 静音探测：系统声音权限（kTCCServiceAudioCapture）被拒的表现是没有表现——tap 建得起来、PCM 按时来，只是全是 0。
// 攒够 10 秒还没见过非零采样就发一次 error { reason: 'silent' }（采集不停，由页面决定）；见过一次信号就不再扫描。
// 真静音的会议也会命中，所以只发一次。

const { spawn } = require('node:child_process')
const os = require('node:os')

const SAMPLE_RATE = 16_000
const CHUNK_MS = 100
const SILENT_SAMPLE_BUDGET = SAMPLE_RATE * 10
const SESSION = /^[A-Za-z0-9_-]{1,100}$/

/** Core Audio process tap 从 macOS 14.2 起才有；Darwin 23.2 = macOS 14.2。 */
function supportedOs(platform = process.platform, release = os.release()) {
  if (platform !== 'darwin') return false
  const [major, minor] = release.split('.').map(Number)
  return major > 23 || (major === 23 && minor >= 2)
}

/** 每块 PCM 的静音判断；见过信号后调用方不再调用。 */
function hasSignal(buffer) {
  for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
    if (buffer.readInt16LE(offset) !== 0) return true
  }
  return false
}

/**
 * @param {{ binaryPath: string, spawnImpl?: typeof spawn, log?: (line: string) => void }} deps
 */
function createSystemAudio({ binaryPath, spawnImpl = spawn, log = line => console.log(line) }) {
  let session = null // { id, child, sender, sequence, silentSamples, sawSignal, warnedSilent }

  function emit(current, event, data) {
    if (current.sender.isDestroyed()) return
    current.sender.send('appshell:systemAudio:event', { event, data })
  }

  function end(current, reason) {
    if (session !== current) return
    session = null
    current.detach()
    current.child.removeAllListeners()
    current.child.stdout?.removeAllListeners()
    current.child.stderr?.removeAllListeners()
    if (current.child.exitCode === null && current.child.signalCode === null) {
      current.child.kill('SIGTERM')
      const timer = setTimeout(() => {
        if (current.child.exitCode === null && current.child.signalCode === null) current.child.kill('SIGKILL')
      }, 5000)
      timer.unref?.()
    }
    if (reason) emit(current, 'error', { sessionId: current.id, reason })
  }

  function start({ sessionId }, sender) {
    if (typeof sessionId !== 'string' || !SESSION.test(sessionId)) throw new Error('sessionId must match [A-Za-z0-9_-]{1,100}')
    if (!supportedOs()) return { started: false, reason: 'unsupported' }
    // 与 Demo 1.1.x 一致：新的 start 接替旧会话（页面重建了采集图却没来得及 stop 时不至于一直 busy）。
    if (session) end(session, null)
    let child
    try {
      child = spawnImpl(binaryPath, ['--sample-rate', String(SAMPLE_RATE), '--chunk-duration', String(CHUNK_MS / 1000)], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      log(`[appshell:systemAudio] spawn failed: ${error.message}`)
      return { started: false, reason: 'failed' }
    }
    const current = { id: sessionId, child, sender, sequence: 0, silentSamples: 0, sawSignal: false, warnedSilent: false, detach: () => {} }
    session = current
    // 页面关了 / 整页重载了（SPA 内路由不算）：没人收数据，停掉采集。
    const gone = () => end(current, null)
    sender.once('destroyed', gone)
    sender.once('did-navigate', gone)
    current.detach = () => {
      sender.removeListener('destroyed', gone)
      sender.removeListener('did-navigate', gone)
    }
    child.stdout.on('data', buffer => {
      if (session !== current) return
      if (!current.sawSignal) {
        if (hasSignal(buffer)) {
          current.sawSignal = true
        } else {
          current.silentSamples += Math.floor(buffer.length / 2)
          if (!current.warnedSilent && current.silentSamples >= SILENT_SAMPLE_BUDGET) {
            current.warnedSilent = true
            log('[appshell:systemAudio] captured only silence; system audio permission is likely missing')
            emit(current, 'error', { sessionId: current.id, reason: 'silent' })
          }
        }
      }
      current.sequence += 1
      emit(current, 'data', { sessionId: current.id, pcm: buffer.toString('base64'), sequence: current.sequence })
    })
    let stderr = ''
    child.stderr.on('data', data => {
      stderr += data.toString('utf8')
      const lines = stderr.split('\n')
      stderr = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const message = JSON.parse(line)
          if (message.message_type === 'error') log(`[appshell:systemAudio] ${message.data?.message ?? line}`)
        } catch {
          log(`[appshell:systemAudio] ${line}`)
        }
      }
    })
    child.on('error', error => {
      log(`[appshell:systemAudio] ${error.message}`)
      end(current, 'failed')
    })
    child.on('exit', (code, signal) => {
      if (session === current) log(`[appshell:systemAudio] capture exited (code ${code}, signal ${signal})`)
      end(current, 'failed')
    })
    return { started: true }
  }

  return {
    start,
    stop({ sessionId }) {
      if (session && session.id === sessionId) end(session, null)
    },
    /** 退出前收尾。 */
    stopAll() {
      if (session) end(session, null)
    },
    capabilities() {
      return supportedOs() ? { available: true } : { available: false, reason: 'unsupported-os' }
    },
    register(guard) {
      guard.handle('appshell:systemAudio:capabilities', async () => this.capabilities())
      guard.handle('appshell:systemAudio:start', async (options, { sender }) => start(options, sender))
      guard.handle('appshell:systemAudio:stop', async options => {
        this.stop(options)
        return true
      })
      // 与 Android 同形：那边按序号释放已交付的缓冲；桌面直接从 stdout 推，没有积压可释放。
      guard.handle('appshell:systemAudio:acknowledge', async () => true)
    },
  }
}

/**
 * Windows：没有 PCM 插件，网页走 getDisplayMedia；这里给受信任页面的请求补 loopback 系统声音（视频轨由页面自己停掉）。
 * 开了 screenCapture 能力组时由那边的选源处理接管，不注册这一个。
 */
function registerLoopbackDisplayMedia({ electron, isTrusted }) {
  const { session, desktopCapturer, screen } = electron
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const contents = request.frame && electron.webContents.fromFrame(request.frame)
    if (!contents || !isTrusted(contents) || request.frame !== contents.mainFrame) {
      callback({})
      return
    }
    try {
      // 缩略图给 0：这里只要来源句柄，多屏 4K 下生成缩略图要几百毫秒。
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      const source = sources.find(candidate => candidate.display_id === String(display.id)) ?? sources[0]
      callback(source ? { video: source, audio: 'loopback' } : {})
    } catch (error) {
      console.error('[appshell:systemAudio] loopback capture unavailable', error)
      callback({})
    }
  })
}

module.exports = { createSystemAudio, registerLoopbackDisplayMedia, supportedOs, hasSignal, SAMPLE_RATE }
