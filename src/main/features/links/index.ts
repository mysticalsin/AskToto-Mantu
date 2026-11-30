/** Public surface of the links feature (G55). */
export { installLinkPolicy } from './install-link-policy'
export { openExternalLink, type OpenExternalLinkDeps } from './open-external-link'
/** Fire-and-forget OS opens (`shell.openExternal`) must not leave a rejection unhandled. */
export { settleFireAndForget } from '../../ipc/settle-promise'
