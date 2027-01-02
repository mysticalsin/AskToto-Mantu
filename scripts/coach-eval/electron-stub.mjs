/** The coach's pure path imports modules that import Electron; none of it is called here. */
const nothing = new Proxy(function stub() {}, {
  get: (_target, key) => (key === 'then' ? undefined : nothing),
  apply: () => nothing
})
export default nothing
export const app = nothing
export const BrowserWindow = nothing
export const ipcMain = nothing
export const safeStorage = nothing
export const session = nothing
export const net = nothing
export const shell = nothing
export const dialog = nothing
export const screen = nothing
export const nativeImage = nothing
export const clipboard = nothing
export const desktopCapturer = nothing
export const systemPreferences = nothing
export const powerMonitor = nothing
export const utilityProcess = nothing
export const webContents = nothing
export const Menu = nothing
export const Tray = nothing
export const Notification = nothing
export const globalShortcut = nothing
