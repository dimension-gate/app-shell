import test from 'node:test'
import assert from 'node:assert/strict'

import { shellPlatform, nativeRecorderAvailable, harmonyShellInfo, webRecordingAvailable } from '../web/index.js'

test('Harmony SDK：识别通用宿主但不宣称 NativeRecorder', () => {
  const info = { protocolVersion: 1, platform: 'harmony', id: 'com.example.app', name: 'Example', appVersion: '1.0.0', build: 1,
    siteOrigin: 'https://example.com', environment: 'test', plugins: ['App', 'Permissions', 'WebRecording'] }
  globalThis.window = { top: null, self: null, location: { origin: info.siteOrigin }, appshellNative: { getInfo: () => JSON.stringify(info) },
    appshell: { platform: 'harmony', plugins: { App: { getInfoSync: () => info }, WebRecording: { setState() {}, addListener() {} } } } }
  globalThis.window.top = globalThis.window.self = globalThis.window
  assert.equal(shellPlatform(), 'harmony')
  assert.equal(nativeRecorderAvailable(), false)
  assert.deepEqual(harmonyShellInfo(), info)
  assert.equal(webRecordingAvailable(), true)
})

test('Harmony SDK：身份不可信时不回退到旧桥', () => {
  globalThis.window = { top: null, self: null, location: { origin: 'https://example.com' },
    appshellNative: { getInfo: () => '{"protocolVersion":1,"platform":"harmony","siteOrigin":"https://evil.example"}' },
    appshell: { platform: 'harmony', plugins: {}, }, demoHarmony: { getInfo: () => JSON.stringify({ protocolVersion: 1, platform: 'harmony', appVersion: '1', siteOrigin: 'https://example.com' }), postMessage() {} } }
  globalThis.window.top = globalThis.window.self = globalThis.window
  assert.equal(shellPlatform(), 'harmony')
  assert.equal(harmonyShellInfo(), undefined)
  assert.equal(nativeRecorderAvailable(), false)
  assert.equal(webRecordingAvailable(), false)
})
