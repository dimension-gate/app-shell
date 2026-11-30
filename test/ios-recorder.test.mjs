import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const recording = path.join(root, 'templates/ios/swift/recording')

test('iOS 原生恢复：Swift 状态机不依赖 WebView 或真实麦克风', { skip: process.platform !== 'darwin' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshell-ios-recorder-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const binary = path.join(dir, 'recovery-tests')
  execFileSync('xcrun', ['swiftc', path.join(recording, 'NativeRecorderRecovery.swift'),
    path.join(root, 'test/ios-recorder-recovery.swift'), '-o', binary], { encoding: 'utf8' })
  const output = execFileSync(binary, [], { encoding: 'utf8' })
  assert.equal(output.match(/^PASS:/gm)?.length, 11, output)
})

test('iOS 原生桥接：后台只落盘，前台重放状态；屏幕 lease 不操作录音会话', () => {
  const plugin = fs.readFileSync(path.join(recording, 'NativeRecorderPlugin.swift'), 'utf8')
  assert.match(plugin, /AVAudioSessionInterruptionWasSuspendedKey/)
  assert.match(plugin, /DispatchSource\.makeTimerSource\(queue: self\.queue\)/)
  assert.match(plugin, /\.AVAudioEngineConfigurationChange/)
  assert.match(plugin, /UIApplication\.didBecomeActiveNotification[\s\S]*recovery\?\.foreground\(\)/)
  assert.match(plugin, /private func emit[\s\S]*guard self\.pageActive else \{ return \}/)
  const lease = fs.readFileSync(path.join(recording, 'ShellMicrophonePlugin.swift'), 'utf8')
  const body = lease.slice(lease.indexOf('private func setForegroundLease'), lease.indexOf('@objc func getStatus'))
  assert.doesNotMatch(body, /setCategory|setActive/)
})
