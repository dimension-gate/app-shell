// Shared by Node configuration/generation and the Mini Program runtime. No URL API required.
export function validateMiniProgramPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 8192) return false
  let decoded = value
  // Keep the original path boundary: an encoded ?/# must not hide encoded traversal.
  let pathname = value.split(/[?#]/, 1)[0]
  for (let depth = 0; depth < 16; depth += 1) {
    if (!decoded.startsWith('/') || decoded.startsWith('//') || /[\\\u0000- \u007f-\u009f]/.test(decoded)) return false
    if (pathname.split('/').some(segment => segment === '.' || segment === '..')) return false
    if (!decoded.includes('%')) return true
    try {
      const next = decodeURIComponent(decoded)
      if (next === decoded) return true
      decoded = next
      pathname = decodeURIComponent(pathname)
    } catch {
      return false
    }
  }
  return false
}

export function validateMiniProgramOrigin(value) {
  if (typeof value !== 'string') return false
  const match = /^https:\/\/([^/:?#@\\\s]+)(?::([0-9]{1,5}))?$/.exec(value)
  if (!match || match[1].length > 253) return false
  if (!match[1].split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return false
  return !match[2] || (Number(match[2]) >= 1 && Number(match[2]) <= 65535)
}

export function miniProgramWebUrl(siteOrigin, entryPath, incomingPath = undefined) {
  if (!validateMiniProgramOrigin(siteOrigin)) throw new Error('Invalid Mini Program siteOrigin')
  if (!validateMiniProgramPath(entryPath)) throw new Error('Invalid Mini Program entryPath')
  const selected = incomingPath === undefined ? entryPath : incomingPath
  if (!validateMiniProgramPath(selected)) throw new Error('Invalid Mini Program path')
  return siteOrigin + selected
}

// ---- Launch routing and page-driven share cards (runtime + Node tests share this code) ----
// No optional chaining / Object.hasOwn: the Mini Program runtime may be an older JavaScriptCore.
const own = (object, key) => object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key)
export const MINI_PROGRAM_SHARE_MESSAGE = 'appshell:share'
const MAX_PARAM_LENGTH = 1024
const MAX_SHARE_TITLE = 64

// Page query values are URI-decoded exactly once (WeChat delivers e.g. `scene` still encoded).
function decodeOnce(value) {
  if (typeof value !== 'string') return null
  try { return decodeURIComponent(value) } catch { return null }
}

function routeSite(environment, route, query) {
  const spec = route.environment
  if (spec === null) return environment.environment
  if (typeof spec === 'string') return own(environment.sites, spec) ? spec : null
  if (!own(query, spec.param)) return environment.environment
  const value = decodeOnce(query[spec.param])
  return value !== null && own(spec.values, value) && own(environment.sites, spec.values[value]) ? spec.values[value] : null
}

function targetPath(target, query) {
  let path = target.path
  for (const name of Object.keys(target.params)) {
    if (!own(query, name)) return null
    const value = decodeOnce(query[name])
    if (value === null || value.length > MAX_PARAM_LENGTH || !new RegExp(target.params[name]).test(value)) return null
    path = path.split('{' + name + '}').join(encodeURIComponent(value))
  }
  return validateMiniProgramPath(path) ? path : null
}

/**
 * Resolve a page launch to { site, url }. routeKey null is the generic `pages/web/index`, which
 * reads only `path` (encodeURIComponent(sitePath)) and `site` (a configured environment name).
 * Anything invalid falls back to the configured entry on the build environment.
 */
export function resolveMiniProgramLaunch(environment, routes, routeKey, query) {
  const fallback = { site: environment.environment, url: miniProgramWebUrl(environment.siteOrigin, environment.entryPath) }
  const input = query !== null && typeof query === 'object' ? query : {}
  if (routeKey === null) {
    const site = own(input, 'site') ? decodeOnce(input.site) : environment.environment
    if (site === null || !own(environment.sites, site)) return fallback
    const path = own(input, 'path') ? decodeOnce(input.path) : environment.entryPath
    if (path === null || !validateMiniProgramPath(path)) return fallback
    return { site, url: miniProgramWebUrl(environment.sites[site], environment.entryPath, path) }
  }
  if (!own(routes, routeKey)) return fallback
  const route = routes[routeKey]
  const site = routeSite(environment, route, input)
  if (site === null) return fallback
  for (const target of route.targets) {
    const path = targetPath(target, input)
    if (path !== null) return { site, url: miniProgramWebUrl(environment.sites[site], environment.entryPath, path) }
  }
  return fallback
}

/** The last well-formed share message in a web-view `message` batch; undefined when none. */
export function latestMiniProgramShareMessage(data) {
  if (!Array.isArray(data)) return undefined
  for (let index = data.length - 1; index >= 0; index -= 1) {
    const item = data[index]
    if (!item || typeof item !== 'object' || item.type !== MINI_PROGRAM_SHARE_MESSAGE || typeof item.pagePath !== 'string') continue
    if (item.share === null) return { pagePath: item.pagePath, share: null }
    const share = item.share
    if (!share || typeof share !== 'object' || typeof share.path !== 'string') continue
    return {
      pagePath: item.pagePath,
      share: {
        title: typeof share.title === 'string' ? share.title : null,
        path: share.path,
        imageUrl: typeof share.imageUrl === 'string' ? share.imageUrl : null,
      },
    }
  }
  return undefined
}

/** Generic card: the entry page only. Never forwards webViewUrl, queries or credentials. */
export function defaultMiniProgramShareCard(environment) {
  const title = environment.appName
  const path = '/pages/web/index'
  // Built as whole literals so the generated TypeScript needs no annotations.
  return environment.shareImage === null ? { title, path } : { title, path, imageUrl: environment.shareImage }
}

/** Path of the generic web-view page for a site path; `site` only when it is not the build environment. */
export function miniProgramWebPagePath(environment, site, sitePath) {
  let path = '/pages/web/index?path=' + encodeURIComponent(sitePath)
  if (site !== environment.environment) path += '&site=' + encodeURIComponent(site)
  return path
}

function currentPath(origin, webViewUrl) {
  if (typeof webViewUrl !== 'string' || (webViewUrl !== origin && webViewUrl.indexOf(origin + '/') !== 0)) return null
  return webViewUrl.slice(origin.length).split(/[?#]/)[0] || '/'
}

/**
 * Card declared by the page currently shown in the web-view, or null. The message must come from
 * the page now displayed (pagePath equals the webViewUrl path) on the site this page loaded; the
 * shared path is re-validated and opened through `pages/web/index` on the same environment.
 */
export function miniProgramShareCard(environment, site, message, webViewUrl) {
  if (!message || !message.share || !own(environment.sites, site)) return null
  const origin = environment.sites[site]
  if (currentPath(origin, webViewUrl) !== message.pagePath) return null
  const share = message.share
  if (!validateMiniProgramPath(share.path)) return null
  const title = typeof share.title === 'string' && share.title.trim() ? share.title.trim().slice(0, MAX_SHARE_TITLE) : environment.appName
  const path = miniProgramWebPagePath(environment, site, share.path)
  const imagePath = typeof share.imageUrl === 'string' && share.imageUrl.indexOf(origin + '/') === 0 ? share.imageUrl.slice(origin.length) : null
  const imageUrl = imagePath !== null && validateMiniProgramPath(imagePath) ? share.imageUrl : environment.shareImage
  return imageUrl === null ? { title, path } : { title, path, imageUrl }
}

// ---- Generic native actions opened by the site through wx.miniProgram.navigateTo ----
const MAX_ACTION_TEXT = 2048

/** Single URI decode of a page query value; null when missing or malformed. */
export function decodeMiniProgramQuery(value) {
  return decodeOnce(value)
}

/**
 * Actions run only when the page directly below is a web-view host (generic page or a route page),
 * so a shared card, mini program code or external launch can never trigger them.
 */
export function miniProgramActionAllowed(stack, routes) {
  if (!Array.isArray(stack) || stack.length < 2) return false
  const previous = stack[stack.length - 2]
  const route = previous && typeof previous.route === 'string' ? previous.route : ''
  return route === 'pages/web/index' || own(routes, route)
}

export function validateMiniProgramImageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || value.indexOf('https://') !== 0) return false
  const rest = value.slice('https://'.length)
  const end = rest.search(/[/?#]/)
  const host = end === -1 ? rest : rest.slice(0, end)
  return validateMiniProgramOrigin('https://' + host) && !/[\\\u0000- \u007f-\u009f]/.test(value)
}

export function validateMiniProgramActionText(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ACTION_TEXT && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)
}

// ---- Moments (朋友圈) card: a native page without web-view, so it can be shared to Moments ----
function validTitle(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= MAX_SHARE_TITLE && !/[\u0000-\u001f\u007f]/.test(value)
}

/**
 * Normalize an untrusted Moments card: `title` (1..64 chars), `path` (safe site path) and optional
 * `image` (https on the card's own site origin; otherwise the configured share image or none).
 * Query values are decoded once. Returns { site, title, path, imageUrl } or null.
 */
export function miniProgramTimelineCard(environment, site, query) {
  if (typeof site !== 'string' || !own(environment.sites, site) || query === null || typeof query !== 'object') return null
  const title = own(query, 'title') ? decodeOnce(query.title) : null
  const path = own(query, 'path') ? decodeOnce(query.path) : null
  if (!validTitle(title) || path === null || !validateMiniProgramPath(path)) return null
  const origin = environment.sites[site]
  const image = own(query, 'image') ? decodeOnce(query.image) : null
  const imagePath = typeof image === 'string' && image.indexOf(origin + '/') === 0 ? image.slice(origin.length) : null
  const remote = imagePath !== null && validateMiniProgramPath(imagePath) && !/[\\\u0000- \u007f-\u009f]/.test(image)
  return { site, title: title.trim(), path, imageUrl: remote ? image : environment.shareImage }
}

/** Query that reopens the same card (Moments, forwarded cards); the local share image is not repeated. */
export function miniProgramTimelineQuery(environment, card) {
  let query = 'title=' + encodeURIComponent(card.title) + '&path=' + encodeURIComponent(card.path) + '&site=' + encodeURIComponent(card.site)
  if (card.imageUrl !== null && card.imageUrl !== environment.shareImage) query += '&image=' + encodeURIComponent(card.imageUrl)
  return query
}
