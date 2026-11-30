// Keep validation identical to the generator; the core deliberately uses no browser/Node APIs.
export {
  validateMiniProgramPath, validateMiniProgramOrigin, miniProgramWebUrl,
  resolveMiniProgramLaunch, latestMiniProgramShareMessage, defaultMiniProgramShareCard, miniProgramShareCard,
  decodeMiniProgramQuery, miniProgramActionAllowed, validateMiniProgramImageUrl, validateMiniProgramActionText,
  miniProgramWebPagePath, miniProgramTimelineCard, miniProgramTimelineQuery,
} from './web-path-core'
