'use strict'
// 应用菜单。文字由网页给（SystemShell.setMenuLabels，跟应用内语言走）；网页还没给的那几项用 Electron 的
// role 自带文字（跟系统语言）。
//
// 两件容易踩的事：
// 1. macOS 上应用菜单必须排在第 0 位：Electron 按位置认，不按 role 认。
// 2. 编辑菜单不能省：macOS 上没有它，输入框里的复制粘贴快捷键整个失效。
//
// devTools（Debug 包，或该环境的 desktop.devTools）决定有没有「显示」菜单（重新加载 / 开发者工具）：
// 正式环境收起它——录音中误按 ⌘R 会把页面连同录音一起重载。缩放与全屏这时挪进「窗口」菜单。

const LABEL_KEYS = [
  'about', 'services', 'hide', 'hideOthers', 'unhide', 'quit',
  'file', 'closeWindow',
  'edit', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll',
  'view', 'reload', 'forceReload', 'devTools', 'resetZoom', 'zoomIn', 'zoomOut', 'fullscreen',
  'window', 'minimize',
]

/** 校验网页给的菜单文字：只认已知键，每条 1~60 个字符；返回规范化后的对象。 */
function normalizeLabels(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('labels 必须是对象')
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!LABEL_KEYS.includes(key)) throw new Error(`未知的菜单文字 ${key}（允许：${LABEL_KEYS.join(', ')}）`)
    if (typeof value !== 'string' || !value || value.length > 60) throw new Error(`菜单文字 ${key} 必须是 1~60 个字符`)
    out[key] = value
  }
  return out
}

/**
 * @param {{ platform: string, appName: string, devTools: boolean, labels: Record<string, string> }} options
 * @returns {import('electron').MenuItemConstructorOptions[]}
 */
function menuTemplate({ platform, appName, devTools, labels }) {
  const mac = platform === 'darwin'
  // 只在网页给了文字时才写 label：不写就用 role 自带的（系统语言），总比空白强
  const item = (role, key) => (labels[key] ? { role, label: labels[key] } : { role })
  const submenu = (key, fallback, items) => ({ label: labels[key] ?? fallback, submenu: items })
  const display = [
    item('resetZoom', 'resetZoom'), item('zoomIn', 'zoomIn'), item('zoomOut', 'zoomOut'),
    { type: 'separator' },
    item('togglefullscreen', 'fullscreen'),
  ]
  const template = []
  if (mac) {
    // macOS 把第一项的标题换成应用名，label 写什么都会被覆盖
    template.push({
      label: appName,
      submenu: [
        item('about', 'about'), { type: 'separator' },
        item('services', 'services'), { type: 'separator' },
        item('hide', 'hide'), item('hideOthers', 'hideOthers'), item('unhide', 'unhide'), { type: 'separator' },
        item('quit', 'quit'),
      ],
    })
  } else {
    // 其他系统没有应用菜单，退出只能放在「文件」里
    template.push(submenu('file', 'File', [item('close', 'closeWindow'), { type: 'separator' }, item('quit', 'quit')]))
  }
  template.push(submenu('edit', 'Edit', [
    item('undo', 'undo'), item('redo', 'redo'), { type: 'separator' },
    item('cut', 'cut'), item('copy', 'copy'), item('paste', 'paste'), item('selectAll', 'selectAll'),
  ]))
  if (devTools) {
    template.push(submenu('view', 'View', [
      item('reload', 'reload'), item('forceReload', 'forceReload'), item('toggleDevTools', 'devTools'),
      { type: 'separator' }, ...display,
    ]))
  }
  template.push(submenu('window', 'Window', [
    item('minimize', 'minimize'), item('close', 'closeWindow'),
    ...(devTools ? [] : [{ type: 'separator' }, ...display]),
  ]))
  return template
}

module.exports = { menuTemplate, normalizeLabels, LABEL_KEYS }
