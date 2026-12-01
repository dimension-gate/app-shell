import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseConfig, CAPABILITIES } from '../src/config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const example = () => JSON.parse(fs.readFileSync(path.join(root, 'examples/demo/appshell.config.json'), 'utf8'))

// 通用能力组 v1：名字与 web/index.js、各平台生成器共用同一份契约。
const NEW_CAPABILITIES = [
  'clipboard', 'localNotifications', 'secureStorage', 'network', 'barcodeScanner', 'biometrics',
  'audioPlayer', 'imagePicker', 'geolocation', 'screen', 'haptics', 'privacyScreen', 'fileSaver',
]

// 在示例配置上追加一个能力组；geolocation 需要先声明 location 与 iOS 说明文字。
function withCapability(capability) {
  const raw = example()
  raw.capabilities = [...raw.capabilities, capability]
  if (capability === 'geolocation') {
    raw.permissions = [...raw.permissions, 'location']
    raw.ios.usageDescriptions.NSLocationWhenInUseUsageDescription = '定位'
  }
  return raw
}

test('通用能力组：13 个能力都在 CAPABILITIES 里，且逐个（以及一起）能通过 parseConfig', () => {
  for (const capability of NEW_CAPABILITIES) {
    assert.ok(CAPABILITIES.includes(capability), `CAPABILITIES 缺 ${capability}`)
    assert.doesNotThrow(() => parseConfig(withCapability(capability), '/repo'), capability)
  }
  const raw = example()
  raw.capabilities = [...raw.capabilities, ...NEW_CAPABILITIES]
  raw.permissions = [...raw.permissions, 'location']
  raw.ios.usageDescriptions.NSLocationWhenInUseUsageDescription = '定位'
  const config = parseConfig(raw, '/repo')
  for (const capability of NEW_CAPABILITIES) assert.ok(config.capabilities.includes(capability), capability)
})

test('通用能力组：权限依赖缺失时分别在 permissions 上报错', () => {
  const barcode = withCapability('barcodeScanner')
  barcode.permissions = barcode.permissions.filter(name => name !== 'camera')
  assert.throws(() => parseConfig(barcode, '/repo'), /启用 barcodeScanner 能力时必须声明 camera/)

  const geo = withCapability('geolocation')
  geo.permissions = geo.permissions.filter(name => name !== 'location')
  assert.throws(() => parseConfig(geo, '/repo'), /启用 geolocation 能力时必须声明 location/)

  const local = withCapability('localNotifications')
  local.permissions = local.permissions.filter(name => name !== 'notifications')
  assert.throws(() => parseConfig(local, '/repo'), /启用 localNotifications 能力时必须声明 notifications/)
})

test('通用能力组：imagePicker 不强制 camera（相册选择不需要权限）', () => {
  const raw = withCapability('imagePicker')
  raw.permissions = raw.permissions.filter(name => name !== 'camera')
  delete raw.ios.usageDescriptions.NSCameraUsageDescription
  assert.doesNotThrow(() => parseConfig(raw, '/repo'))
})

test('android.urlSchemes：可省略（默认 []）、小写 scheme、去重', () => {
  const omitted = parseConfig(example(), '/repo')
  assert.deepEqual(omitted.android.urlSchemes, [])

  const empty = example()
  empty.android.urlSchemes = []
  assert.deepEqual(parseConfig(empty, '/repo').android.urlSchemes, [])

  const valid = example()
  valid.android.urlSchemes = ['myapp', 'myapp-push']
  assert.deepEqual(parseConfig(valid, '/repo').android.urlSchemes, ['myapp', 'myapp-push'])

  const upper = example()
  upper.android.urlSchemes = ['MyApp']
  assert.throws(() => parseConfig(upper, '/repo'), /android\.urlSchemes\[0\]/)

  const duplicate = example()
  duplicate.android.urlSchemes = ['myapp', 'myapp']
  assert.throws(() => parseConfig(duplicate, '/repo'), /android\.urlSchemes: 有重复/)

  const notArray = example()
  notArray.android.urlSchemes = 'myapp'
  assert.throws(() => parseConfig(notArray, '/repo'), /android\.urlSchemes: 必须是数组/)
})
