import routes from '../../../env/routes'
import { decodeMiniProgramQuery, miniProgramActionAllowed, validateMiniProgramImageUrl } from '../../../lib/web-path'

// The site opens this page to show an image in WeChat's native viewer (zoom, long-press save/forward).
// Returning from the viewer closes the page again.
Page({
  data: { failed: false },
  shows: 0,
  onLoad(query: Record<string, string>) {
    const url = decodeMiniProgramQuery(query.url)
    if (!miniProgramActionAllowed(getCurrentPages(), routes) || !validateMiniProgramImageUrl(url)) {
      this.setData({ failed: true })
      return
    }
    wx.previewImage({ urls: [url], current: url, showmenu: true, fail: () => this.setData({ failed: true }) })
  },
  onShow() {
    this.shows += 1
    if (this.shows > 1 && !this.data.failed) wx.navigateBack({ delta: 1 })
  },
  onBack() {
    wx.navigateBack({ delta: 1 })
  },
})
