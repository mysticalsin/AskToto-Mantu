// Benchmark-only stand-in for `electron` so the main-process CLI module can run under plain node.
export const app = { isPackaged: false, getPath: () => process.env.ASKTOTO_USERDATA ?? '/private/tmp', getAppPath: () => process.cwd() }
export const shell = { openPath: async () => '' }
export default { app, shell }
