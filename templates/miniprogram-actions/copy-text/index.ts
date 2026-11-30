import routes from '../../../env/routes'
import { decodeMiniProgramQuery, miniProgramActionAllowed, validateMiniProgramActionText } from '../../../lib/web-path'

// The site opens this page to put text on the clipboard with WeChat's native API, then returns.
Page({
  data: { failed: false },
  onLoad(query: Record<string, string>) {
    const text = decodeMiniProgramQuery(query.text)
    if (!miniProgramActionAllowed(getCurrentPages(), routes) || !validateMiniProgramActionText(text)) {
      this.setData({ failed: true })
      return
    }
    wx.setClipboardData({
      data: text,
      success: () => wx.navigateBack({ delta: 1 }),
      fail: () => this.setData({ failed: true }),
    })
  },
  onBack() {
    wx.navigateBack({ delta: 1 })
  },
})
