import environment from '../../../env/config'
import routes from '../../../env/routes'
import {
  decodeMiniProgramQuery, miniProgramActionAllowed, miniProgramTimelineCard, miniProgramTimelineQuery, miniProgramWebPagePath,
  defaultMiniProgramShareCard,
} from '../../../lib/web-path'

// Moments (朋友圈) cannot share a page that contains web-view, and single-page mode disables
// web-view. This page has no web-view: opened by the site it shows the card and enables
// shareTimeline; opened from Moments (scene 1154) it renders only the static card, so WeChat's
// bottom bar can take the viewer into the full mini program, where it redirects to the web-view.
const SINGLE_PAGE_SCENE = 1154

function enterScene(): number {
  try {
    const options = typeof wx.getEnterOptionsSync === 'function' ? wx.getEnterOptionsSync() : wx.getLaunchOptionsSync()
    return options && typeof options.scene === 'number' ? options.scene : 0
  } catch {
    return 0
  }
}

Page({
  data: { mode: 'invalid', card: null, appName: environment.appName },
  card: null,
  onLoad(query: Record<string, string>) {
    const stack = getCurrentPages()
    const fromHost = miniProgramActionAllowed(stack, routes)
    // From a web-view page the site is the one that page loaded; otherwise the card names it.
    const site = fromHost ? stack[stack.length - 2].site : decodeMiniProgramQuery(query.site)
    const card = miniProgramTimelineCard(environment, site, query)
    if (!card) {
      this.setData({ mode: 'invalid' })
      return
    }
    this.card = card
    if (fromHost) {
      // Single-page mode shows the JSON title (the app name); only the compose view gets its own title.
      wx.setNavigationBarTitle({ title: '分享到朋友圈' })
      wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] })
      this.setData({ mode: 'compose', card })
      return
    }
    // The static card shows in single-page mode and while (or if failing) redirecting otherwise.
    this.setData({ mode: 'single', card })
    if (enterScene() === SINGLE_PAGE_SCENE) return
    wx.redirectTo({ url: miniProgramWebPagePath(environment, card.site, card.path) })
  },
  onShareTimeline() {
    const card = this.card
    if (!card) return { title: environment.appName }
    const result = { title: card.title, query: miniProgramTimelineQuery(environment, card) }
    return card.imageUrl === null ? result : Object.assign(result, { imageUrl: card.imageUrl })
  },
  onShareAppMessage() {
    const card = this.card
    if (!card) return defaultMiniProgramShareCard(environment)
    const result = { title: card.title, path: miniProgramWebPagePath(environment, card.site, card.path) }
    return card.imageUrl === null ? result : Object.assign(result, { imageUrl: card.imageUrl })
  },
  onBack() {
    wx.navigateBack({ delta: 1 })
  },
})
