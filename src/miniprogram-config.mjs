// Strict validation of the Mini Program web-view features: launch routes, share card, sitemap.
// Shared by config parsing (appshell.config.json) and generation (which may receive raw objects).
import { validateMiniProgramPath } from '../templates/miniprogram/miniprogram/lib/web-path-core.js'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const MINI_PROGRAM_PAGE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/
const QUERY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const QUERY_VALUE = /^[A-Za-z0-9_.-]{1,64}$/
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]{0,63})\}/g
const SITEMAP_MATCHING = ['exact', 'inclusive', 'exclusive', 'partial']
export const MAX_ROUTES = 50
const MAX_TARGETS = 10
const MAX_PATTERN = 256
export const MINI_PROGRAM_IMAGE = /\.(?:jpg|jpeg|png)$/i
// Pages the generator owns: the generic page, anything under env/ and lib/ (generated runtime),
// plus the top-level app / sitemap files and project configs the shell writes.
const RESERVED_ROOTS = ['pages/web', 'env', 'lib']
const RESERVED_PAGES = new Set(['app', 'sitemap', 'project.config', 'project.private.config'])
const reservedPage = page => {
  const lower = page.toLowerCase()
  return RESERVED_ROOTS.some(root => lower === root || lower.startsWith(`${root}/`)) || RESERVED_PAGES.has(lower)
}

function exactKeys(value, where, keys, bad) {
  if (!object(value)) bad(where, '必须是对象')
  for (const key of keys) if (!Object.hasOwn(value, key)) bad(`${where}.${key}`, '必须显式配置（可写 null 的写 null）')
  for (const key of Object.keys(value)) if (!keys.includes(key)) bad(`${where}.${key}`, `未知字段（允许：${keys.join(', ')}）`)
}

function environmentName(value, where, environments, bad) {
  if (typeof value !== 'string' || !environments.includes(value)) bad(where, `必须是已配置的环境名（${environments.join(', ')}）`)
}

function pattern(value, where, bad) {
  if (typeof value !== 'string' || value.length < 2 || value.length > MAX_PATTERN || !value.startsWith('^') || !value.endsWith('$')) {
    bad(where, `必须是以 ^ 开头、$ 结尾的正则字符串（至多 ${MAX_PATTERN} 字符）`)
  }
  try { new RegExp(value) } catch { bad(where, '不是有效的正则表达式') }
}

function target(value, where, bad) {
  exactKeys(value, where, ['params', 'path'], bad)
  if (!object(value.params)) bad(`${where}.params`, '必须是对象（不读参数写 {}）')
  for (const [name, regex] of Object.entries(value.params)) {
    if (!QUERY_NAME.test(name)) bad(`${where}.params.${name}`, '参数名只含字母、数字、_，不以数字开头')
    pattern(regex, `${where}.params.${name}`, bad)
  }
  if (typeof value.path !== 'string') bad(`${where}.path`, '必须是站内路径模板')
  const used = [...value.path.matchAll(PLACEHOLDER)].map(match => match[1])
  if (new Set(used).size !== used.length) bad(`${where}.path`, '每个占位符只能出现一次')
  const declared = Object.keys(value.params)
  for (const name of used) if (!declared.includes(name)) bad(`${where}.path`, `占位符 {${name}} 没有在 params 中声明`)
  for (const name of declared) if (!used.includes(name)) bad(`${where}.params.${name}`, '声明的参数必须在 path 中使用（不转发未使用的参数）')
  const sample = value.path.replace(PLACEHOLDER, 'x')
  if (/[{}]/.test(sample) || !validateMiniProgramPath(sample)) bad(`${where}.path`, '必须是安全站内路径（如 /share/{token}），不能是 URL、穿越路径或控制字符')
}

/** Validate `miniprogram.routes`; returns the page list. */
export function validateMiniProgramRoutes(routes, environments, bad) {
  if (!Array.isArray(routes)) bad('miniprogram.routes', '必须是数组（不需要路由写 []）')
  if (routes.length > MAX_ROUTES) bad('miniprogram.routes', `至多 ${MAX_ROUTES} 条`)
  const pages = []
  routes.forEach((route, index) => {
    const where = `miniprogram.routes[${index}]`
    exactKeys(route, where, ['page', 'environment', 'targets'], bad)
    if (typeof route.page !== 'string' || !MINI_PROGRAM_PAGE.test(route.page) || route.page.length > 128) bad(`${where}.page`, '必须是不含后缀的小程序页面路径，如 pages/share/index')
    if (reservedPage(route.page)) bad(`${where}.page`, 'pages/web、env、lib、app、sitemap 等保留给通用壳')
    if (pages.includes(route.page)) bad(`${where}.page`, '页面重复')
    pages.push(route.page)
    const spec = route.environment
    if (typeof spec === 'string') environmentName(spec, `${where}.environment`, environments, bad)
    else if (spec !== null) {
      exactKeys(spec, `${where}.environment`, ['param', 'values'], bad)
      if (typeof spec.param !== 'string' || !QUERY_NAME.test(spec.param)) bad(`${where}.environment.param`, '必须是查询参数名')
      if (!object(spec.values) || Object.keys(spec.values).length === 0) bad(`${where}.environment.values`, '必须是非空对象：参数值 → 环境名')
      for (const [value, name] of Object.entries(spec.values)) {
        if (!QUERY_VALUE.test(value)) bad(`${where}.environment.values.${value}`, '参数值只含字母、数字、. _ -')
        environmentName(name, `${where}.environment.values.${value}`, environments, bad)
      }
    }
    if (!Array.isArray(route.targets) || route.targets.length === 0 || route.targets.length > MAX_TARGETS) bad(`${where}.targets`, `必须是 1..${MAX_TARGETS} 个目标`)
    route.targets.forEach((item, targetIndex) => {
      target(item, `${where}.targets[${targetIndex}]`, bad)
      // A target without parameters always matches; anything after it could never be chosen.
      if (Object.keys(item.params).length === 0 && targetIndex !== route.targets.length - 1) bad(`${where}.targets[${targetIndex}]`, '无参数目标总会命中，必须放在最后')
    })
  })
  return pages
}

/** Environment names a route may open besides the build environment. */
export function routeEnvironments(routes) {
  const names = new Set()
  for (const route of routes) {
    if (typeof route.environment === 'string') names.add(route.environment)
    else if (route.environment !== null) for (const name of Object.values(route.environment.values)) names.add(name)
  }
  return [...names]
}

export const MINI_PROGRAM_ACTIONS = { previewImage: 'preview-image', copyText: 'copy-text', shareTimeline: 'share-timeline' }

/** Generic native pages the site may open with wx.miniProgram.navigateTo; [] enables none. */
export function validateMiniProgramActions(actions, bad) {
  if (!Array.isArray(actions)) bad('miniprogram.actions', `必须是数组（不用写 []），可选：${Object.keys(MINI_PROGRAM_ACTIONS).join(' / ')}`)
  for (const action of actions) if (!Object.hasOwn(MINI_PROGRAM_ACTIONS, action)) bad('miniprogram.actions', `未知动作 ${String(action)}（可选：${Object.keys(MINI_PROGRAM_ACTIONS).join(' / ')}）`)
  if (new Set(actions).size !== actions.length) bad('miniprogram.actions', '动作重复')
}

export function validateMiniProgramShare(share, bad) {
  if (share === null) return
  exactKeys(share, 'miniprogram.share', ['image'], bad)
  if (share.image !== null && (typeof share.image !== 'string' || !MINI_PROGRAM_IMAGE.test(share.image))) bad('miniprogram.share.image', '必须是仓库内 .jpg / .jpeg / .png 相对路径，或 null')
}

/** Validate `miniprogram.sitemap` rules; page names are checked against registered pages at generation. */
export function validateMiniProgramSitemap(sitemap, bad) {
  if (sitemap === null) return
  exactKeys(sitemap, 'miniprogram.sitemap', ['rules'], bad)
  if (!Array.isArray(sitemap.rules) || sitemap.rules.length === 0) bad('miniprogram.sitemap.rules', '必须是非空数组（不需要索引规则时 sitemap 写 null）')
  sitemap.rules.forEach((rule, index) => {
    const where = `miniprogram.sitemap.rules[${index}]`
    exactKeys(rule, where, ['action', 'page', 'params', 'matching', 'priority'], bad)
    if (!['allow', 'disallow'].includes(rule.action)) bad(`${where}.action`, '必须是 allow 或 disallow')
    if (rule.page !== '*' && (typeof rule.page !== 'string' || !MINI_PROGRAM_PAGE.test(rule.page))) bad(`${where}.page`, '必须是页面路径或 *')
    if (rule.params !== null && (!Array.isArray(rule.params) || rule.params.length === 0 || !rule.params.every(name => typeof name === 'string' && QUERY_NAME.test(name)))) bad(`${where}.params`, '必须是非空参数名数组或 null')
    if (rule.matching !== null && !SITEMAP_MATCHING.includes(rule.matching)) bad(`${where}.matching`, `必须是 ${SITEMAP_MATCHING.join(' / ')} 或 null`)
    if (rule.matching !== null && rule.params === null) bad(`${where}.matching`, 'matching 需要同时声明 params')
    if (rule.priority !== null && (!Number.isInteger(rule.priority) || rule.priority < 0)) bad(`${where}.priority`, '必须是非负整数或 null')
  })
}

/** WeChat sitemap.json content: explicit nulls become omitted keys. */
export function sitemapJson(sitemap) {
  return {
    rules: sitemap.rules.map(rule => Object.fromEntries(Object.entries(rule).filter(([, value]) => value !== null))),
  }
}
