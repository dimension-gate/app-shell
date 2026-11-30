'use strict'
// 系统隐私设置页的地址：Permissions.openSettings（lib/permissions.js）与 SystemShell.openPrivacySettings（lib/system.js）
// 共用这里的常量，同一个名字不会在两个插件里打开两个不同的页。纯数据，不 require electron（单测直接读）。

const MAC = 'x-apple.systempreferences:com.apple.preference.security?'

const MAC_MICROPHONE = `${MAC}Privacy_Microphone`
const MAC_CAMERA = `${MAC}Privacy_Camera`
const MAC_SCREEN = `${MAC}Privacy_ScreenCapture`
// 系统声音走 Core Audio process tap（audiotee，macOS 14.2+），TCC 服务是 kTCCServiceAudioCapture（Info.plist 的
// NSAudioCaptureUsageDescription），对应「屏幕与系统录音」页里的「仅系统录音」一栏，不是屏幕录制那一栏：
// 只勾屏幕录制不够，拒了它采到的是全静音。
const MAC_SYSTEM_AUDIO = `${MAC}Privacy_AudioCapture`

const WIN_MICROPHONE = 'ms-settings:privacy-microphone'

/** SystemShell.openPrivacySettings({ pane }) 认的面板。 */
const PRIVACY_PANES = {
  darwin: {
    microphone: MAC_MICROPHONE,
    screen: MAC_SCREEN,
    systemAudio: MAC_SYSTEM_AUDIO,
    notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  },
  win32: {
    microphone: WIN_MICROPHONE,
    screen: 'ms-settings:privacy-graphicscaptureprogrammatic',
    // Windows 的系统声音走 getDisplayMedia + loopback，没有单独授权，给麦克风页
    systemAudio: WIN_MICROPHONE,
    notifications: 'ms-settings:notifications',
  },
}

/** Permissions.openSettings({ name }) 认的权限名。 */
const PERMISSION_SETTINGS = {
  darwin: {
    microphone: MAC_MICROPHONE,
    camera: MAC_CAMERA,
    notifications: 'x-apple.systempreferences:com.apple.preference.notifications',
    systemAudio: MAC_SYSTEM_AUDIO,
  },
  win32: {
    microphone: WIN_MICROPHONE,
    camera: 'ms-settings:privacy-webcam',
    notifications: 'ms-settings:notifications',
    systemAudio: WIN_MICROPHONE,
  },
}

module.exports = { PRIVACY_PANES, PERMISSION_SETTINGS }
