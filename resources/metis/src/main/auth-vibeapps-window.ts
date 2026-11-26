/**
 * The Electron window behind the VibeApps sign-in (auth-vibeapps.ts).
 *
 * - Its own in-memory session (`vibeapps-signin-<random>`, no `persist:` prefix): the VibeApps cookie never touches the
 *   app's main session or the disk, and it is erased when the window closes.
 * - Sandboxed, no Node, no preload, context isolation: the pages shown are Microsoft's and VibeApps', never trusted.
 * - Every permission request (camera, microphone, location, notifications…) is refused, pop-ups are refused, and only
 *   https navigations are allowed.
 * - The managed egress allowlist applies to this session too (net/egress-guard.ts hooks only the default session).
 * - Private View: the window follows the "hide from screen capture" setting, like every other Métis window.
 * - Nothing about the pages, cookies or the /api/me answer is logged.
 */
import { BrowserWindow, session } from 'electron'
import { randomBytes } from 'node:crypto'
import { devEnv } from './dev-env'
import { installEgressGuard } from './net/egress-guard'
import { getEgressAllowlist, getSettings } from './store'
import type { VibeAppsWindow } from './auth-vibeapps'

/** One /api/me call may not hold the sign-in hostage: a hung request is abandoned after this long. */
const ME_TIMEOUT_MS = 10_000

function contentProtectionOn(): boolean {
  if (devEnv('ASKTOTO_DISABLE_CP')) return false
  return getSettings().contentProtection
}

function httpsOnly(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

export function openVibeAppsWindow(
  url: string,
  hooks: { onNavigated(url: string): void; onClosed(): void }
): VibeAppsWindow {
  const partition = `vibeapps-signin-${randomBytes(12).toString('hex')}`
  const ses = session.fromPartition(partition, { cache: false })
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  // Same allowlist as the rest of the app; the global fetch is left alone (no-op setter).
  installEgressGuard(getEgressAllowlist(), { webRequest: ses.webRequest, setGlobalFetch: () => {} })

  const win = new BrowserWindow({
    width: 520,
    height: 720,
    title: 'Sign in to Métis',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false
    }
  })
  win.setContentProtection(contentProtectionOn())
  let closed = false
  const erase = (): void => {
    ses.clearStorageData().catch(() => {
      /* in-memory partition: gone with the process anyway */
    })
  }

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const blockInsecure = (event: { preventDefault(): void }, target: string): void => {
    if (!httpsOnly(target)) event.preventDefault()
  }
  win.webContents.on('will-navigate', (e, target) => blockInsecure(e, target))
  win.webContents.on('will-redirect', (e, target) => blockInsecure(e, target))
  win.webContents.on('did-navigate', (_e, navigated) => hooks.onNavigated(navigated))
  win.webContents.on('did-navigate-in-page', (_e, navigated) => hooks.onNavigated(navigated))
  win.on('closed', () => {
    const byUser = !closed
    closed = true
    erase()
    if (byUser) hooks.onClosed()
  })
  const reveal = (): void => {
    if (!win.isDestroyed() && !win.isVisible()) win.show()
  }
  win.once('ready-to-show', reveal)
  // An offline first load never becomes ready-to-show: show the error page instead of a hidden window.
  win.webContents.on('did-fail-load', reveal)
  void win.loadURL(url)

  return {
    async fetchJson(target: string) {
      const res = await ses.fetch(target, {
        headers: { Accept: 'application/json' },
        credentials: 'include',
        redirect: 'manual',
        signal: AbortSignal.timeout(ME_TIMEOUT_MS)
      })
      const type = res.headers.get('content-type') || ''
      const body = type.includes('application/json') ? await res.json().catch(() => null) : null
      return { status: res.status, body }
    },
    close() {
      if (closed) return
      closed = true
      if (!win.isDestroyed()) win.destroy()
      erase()
    }
  }
}
