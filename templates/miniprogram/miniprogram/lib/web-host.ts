import environment from '../env/config'
import routes from '../env/routes'
import { resolveMiniProgramLaunch, latestMiniProgramShareMessage, defaultMiniProgramShareCard, miniProgramShareCard } from './web-path'

// WeChat delivers web-view postMessage batches at share time, sometimes just after
// onShareAppMessage runs; the share `promise` waits briefly before using the generic card.
const SHARE_WAIT_MS = 1000

/** Page options for the generic web-view page (routeKey null) and every configured route page. */
export function webHostPage(routeKey: string | null) {
  return {
    data: { webViewUrl: '', loadError: false },
    retryUrl: '',
    site: '',
    shareMessage: null,
    shareWaiter: null,
    onLoad(query: Record<string, string>) {
      // Only configured query parameters are read; raw src/url values are never loaded.
      const launch = resolveMiniProgramLaunch(environment, routes, routeKey, query)
      this.site = launch.site
      this.retryUrl = launch.url
      this.setData({ webViewUrl: launch.url, loadError: false })
    },
    onWebLoad() {
      this.setData({ loadError: false })
    },
    onWebError() {
      this.setData({ loadError: true })
    },
    onRetry() {
      this.setData({ webViewUrl: '', loadError: false }, () => {
        this.setData({ webViewUrl: this.retryUrl })
      })
    },
    onWebMessage(event: { detail?: { data?: unknown } }) {
      const message = latestMiniProgramShareMessage(event && event.detail ? event.detail.data : undefined)
      if (message !== undefined) this.shareMessage = message
      if (this.shareWaiter) this.shareWaiter()
    },
    onShareAppMessage(options: { webViewUrl?: string }) {
      const webViewUrl = options ? options.webViewUrl : undefined
      const fallback = defaultMiniProgramShareCard(environment)
      const card = miniProgramShareCard(environment, this.site, this.shareMessage, webViewUrl)
      if (card) return card
      const page = this
      return Object.assign({}, fallback, {
        promise: new Promise(resolve => {
          const timer = setTimeout(() => { page.shareWaiter = null; resolve(fallback) }, SHARE_WAIT_MS)
          page.shareWaiter = () => {
            clearTimeout(timer)
            page.shareWaiter = null
            resolve(miniProgramShareCard(environment, page.site, page.shareMessage, webViewUrl) || fallback)
          }
        }),
      })
    },
  }
}
