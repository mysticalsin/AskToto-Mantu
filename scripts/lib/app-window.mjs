/**
 * The app's own window under Playwright's Electron driver.
 *
 * `firstWindow()` can be another page: at its start the app opens one bare page and closes it again, to warm up the
 * window's constructor (src/main/boot-window-rendering.ts). The driver reports that page as a window as well, whenever
 * it sees it in time. On ten hosted Windows PCs that was so in 31 of 94 starts.
 */
export async function appWindow(app, { timeoutMs = 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      // A page that closes while it is asked, or has no answer after a second, is passed over and asked again.
      const found = await page
        .waitForFunction(() => !!window.toto, undefined, { timeout: 1_000 })
        .then(
          () => true,
          () => false
        )
      if (found) return page
    }
    const { exitCode } = app.process()
    if (exitCode !== null) throw new Error(`the app ended with code ${exitCode} before its window came`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`the app showed no window of its own; open pages: ${app.windows().length}`)
}
