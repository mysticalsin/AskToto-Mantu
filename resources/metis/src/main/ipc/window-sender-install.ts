import { BrowserWindow, type WebContents } from 'electron'
import { coachWebContents } from '../windows/coach-window'
import { installWindowSenderPolicy, type PolicyEvent } from './window-sender-policy'

function sameTopFrame(event: PolicyEvent, contents: WebContents): boolean {
  if (event.sender !== contents) return false
  const frame = event.senderFrame
  if (!frame || frame.parent !== null) return false
  try {
    return frame.url === contents.getURL()
  } catch {
    return false
  }
}

/** Bind the allowlist to the live main window, the coach pin, and any other app BrowserWindow. */
export function installAppWindowSenderPolicy(deps: {
  mainWindow(): BrowserWindow | null
  onboardingLive(): boolean
  onDenied?(reason: 'sender' | 'frame'): void
}): void {
  installWindowSenderPolicy({
    mainSender(event) {
      const win = deps.mainWindow()
      if (!win || win.isDestroyed()) return false
      return sameTopFrame(event, win.webContents)
    },
    coachSender(event) {
      const contents = coachWebContents()
      if (!contents) return false
      return sameTopFrame(event, contents)
    },
    onboardingLive: () => deps.onboardingLive(),
    appSender(event) {
      const contents = event.sender as WebContents
      let win: BrowserWindow | null
      try {
        win = BrowserWindow.fromWebContents(contents)
      } catch {
        return false
      }
      if (!win || win.isDestroyed()) return false
      return sameTopFrame(event, win.webContents)
    },
    onDenied: deps.onDenied
  })
}

export { assertListedRead } from './window-sender-policy'
