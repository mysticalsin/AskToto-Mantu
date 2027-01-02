/**
 * electron-updater registers its quit installer right after 'update-downloaded', in the same tick, and only while
 * `autoInstallOnAppQuit` is on. The flag is on for that moment alone: no quit can run before the tick ends, and only
 * verification turns it on again. macOS is left out, because there the flag stages the unverified file at once.
 */
export function registerQuitInstaller(updater: { autoInstallOnAppQuit: boolean }): void {
  if (process.platform === 'darwin') return
  updater.autoInstallOnAppQuit = true
  queueMicrotask(() => {
    updater.autoInstallOnAppQuit = false
  })
}
