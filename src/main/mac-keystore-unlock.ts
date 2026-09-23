import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { createDecipheriv } from 'node:crypto'
import { overlayUsesHover, type OverlayLayout } from '@shared/overlay-chrome'

const LEGACY_KEYCHAIN_SETTINGS = Buffer.from('ATKENC1\n')
const FILE_ENCRYPTED_SETTINGS = Buffer.from('ATKENC2\n')
const FILE_ENCRYPTED_API_KEY = Buffer.from('ATKAES1\n')
const FIRST_VISIBLE_PAINT = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'
const MAX_LOCAL_CACHE_PROBE_BYTES = 2 * 1024 * 1024

/** Unmarked legacy caches can be proved local only by their AES-GCM tag, never by their prefix. */
function isLocallyEncryptedCache(buf: Buffer, key: Buffer): boolean {
  if (buf.length < 28 || buf.length > MAX_LOCAL_CACHE_PROBE_BYTES) return false
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
    decipher.setAuthTag(buf.subarray(12, 28))
    decipher.update(buf.subarray(28))
    decipher.final()
    return true
  } catch {
    return false
  }
}

/** Inspect bytes only. Never ask Keychain before an unlock surface is visible. */
export function macProfileRequiresVisibleUnlock(userData: string): boolean {
  const keyPath = join(userData, 'secret-key.bin')
  let rawFileKey: Buffer | null = null
  try {
    if (existsSync(keyPath)) {
      rawFileKey = readFileSync(keyPath)
      if (rawFileKey.length !== 32) return true
    }
  } catch {
    return true // an inaccessible existing key must not look like a fresh profile
  }
  const markerOf = (path: string): 'missing' | 'keychain' | 'file' | 'other' | 'unreadable' => {
    let fd: number | undefined
    try {
      fd = openSync(path, 'r')
      const marker = Buffer.alloc(LEGACY_KEYCHAIN_SETTINGS.length)
      if (readSync(fd, marker, 0, marker.length, 0) !== marker.length) return 'other'
      if (marker.equals(LEGACY_KEYCHAIN_SETTINGS)) return 'keychain'
      if (marker.equals(FILE_ENCRYPTED_SETTINGS)) return 'file'
      return 'other'
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch { /* the marker decision above remains valid */ }
      }
    }
  }
  const live = markerOf(join(userData, 'settings.json'))
  const recovered = markerOf(join(userData, 'settings.json.recovered'))
  // Provider keys and the Dust OAuth refresh file can be read before createWindow(). Their old
  // unmarked safeStorage blobs (or plaintext provider keys migrated on read) can ask Keychain.
  for (const name of ['key-cloudflare.bin', 'key-dust.bin', 'dust-refresh.bin']) {
    let fd: number | undefined
    try {
      fd = openSync(join(userData, name), 'r')
      const marker = Buffer.alloc(FILE_ENCRYPTED_API_KEY.length)
      if (fstatSync(fd).size <= marker.length ||
          readSync(fd, marker, 0, marker.length, 0) !== marker.length ||
          !marker.equals(FILE_ENCRYPTED_API_KEY)) return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch { /* the marker decision above remains valid */ }
      }
    }
  }
  // readUserRaw() can fall back to .recovered. A Keychain-backed recovery copy can therefore
  // prompt even when the live V2 file and raw key look safe. A recovery-only profile must also
  // pass the visible fail-closed preflight instead of appearing to be a fresh onboarding.
  if (live === 'unreadable' || recovered === 'unreadable' ||
    (live === 'missing' && recovered !== 'missing') ||
    live === 'keychain' || recovered === 'keychain' ||
    (!rawFileKey && (live === 'file' || recovered === 'file'))) return true
  // The old local-keystore package and the signed package both wrote unmarked cache blobs. A
  // healthy raw-AES cache authenticates against the local 32-byte key without a macOS prompt.
  // Anything else may be safeStorage-wrapped and must wait for a visible surface before it is read.
  for (const name of ['auth-session.bin', 'license-cache.bin']) {
    const path = join(userData, name)
    let fd: number | undefined
    try {
      fd = openSync(path, 'r')
      const size = fstatSync(fd).size
      if (size < 28 || size > MAX_LOCAL_CACHE_PROBE_BYTES ||
          !rawFileKey || !isLocallyEncryptedCache(readFileSync(fd), rawFileKey)) return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch { /* unreadable cache will be retried behind the unlock cover */ }
      }
    }
  }
  return false
}

/** An automatic settings write must remain behind the painted unlock cover on signed Macs. */
export function macOperatorSeedRequiresVisibleUnlock(
  settings: { operatorUrl: string; operatorIngestSecret: string },
  env: { METIS_OPERATOR_URL?: string; METIS_OPERATOR_INGEST_SECRET?: string }
): boolean {
  return (!settings.operatorUrl && !!env.METIS_OPERATOR_URL && /^https:\/\//i.test(env.METIS_OPERATOR_URL)) ||
    (!settings.operatorIngestSecret && !!env.METIS_OPERATOR_INGEST_SECRET)
}

/** A packaged key can write to safeStorage on first boot, even when the profile itself is local. */
export function macEmbeddedCloudflareSeedRequiresVisibleUnlock(userData: string, resourcesPath: string): boolean {
  return existsSync(join(resourcesPath, 'cloudflare-embed', 'key.json')) &&
    !existsSync(join(userData, '.cloudflare-key-seeded'))
}

/** Saved Hide/Island and the closed right-edge tab are intentionally parked after boot. */
export function macUnlockHandoffIsParked(
  onboardingDone: boolean,
  layout: OverlayLayout,
  mainWidth: number,
  rightEdgeTabWidth: number
): boolean {
  return onboardingDone && (overlayUsesHover(layout) || mainWidth <= rightEdgeTabWidth)
}

type UnlockWindow = {
  once(event: 'ready-to-show', listener: () => void): unknown
  loadURL(url: string): Promise<void>
  show(): void
  isDestroyed?(): boolean
  webContents: { executeJavaScript(script: string): Promise<unknown> }
}

function withDeadline<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The secure unlock window did not paint.')), milliseconds)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/** Keep all protected reads AFTER the neutral window's first visible animation frame. */
export async function unlockAfterFirstPaint(
  window: UnlockWindow,
  url: string,
  unlock: () => void,
  retryOrQuit: (error: unknown) => Promise<boolean>
): Promise<boolean> {
  const ready = new Promise<void>((resolve) => window.once('ready-to-show', resolve))
  await withDeadline(Promise.all([ready, window.loadURL(url)]), 8_000)
  window.show()
  await withDeadline(window.webContents.executeJavaScript(FIRST_VISIBLE_PAINT), 5_000)
  for (;;) {
    if (window.isDestroyed?.()) return false
    try {
      unlock()
      return true
    } catch (error) {
      if (!(await retryOrQuit(error))) return false
    }
  }
}

/** Keep the neutral cover until the normal Métis renderer has a visible frame. */
export function retireUnlockWindowAfterMainPaint(
  main: {
    isVisible(): boolean
    webContents: {
      isLoadingMainFrame(): boolean
      once(event: 'did-finish-load', listener: () => void): unknown
      executeJavaScript(script: string): Promise<unknown>
    }
  },
  unlockWindow: { isDestroyed(): boolean; close(): void },
  parkedByDesign: boolean,
  onPaintFailure: () => void
): void {
  let settled = false
  let timer: ReturnType<typeof setTimeout>
  const fail = (): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    try { onPaintFailure() } catch { /* boot is already failing; avoid a second unhandled rejection */ }
  }
  timer = setTimeout(fail, 10_000)
  const retire = (): void => {
    // Hide/Island and the closed right-edge tab deliberately start parked, sometimes at opacity 0.
    // Chromium may throttle RAF there; did-finish-load is enough because no full surface should paint.
    if (parkedByDesign) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!unlockWindow.isDestroyed()) unlockWindow.close()
      return
    }
    if (!main.isVisible()) return // unexpected invisibility takes the bounded failure path
    void main.webContents.executeJavaScript(FIRST_VISIBLE_PAINT).then(() => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!unlockWindow.isDestroyed()) unlockWindow.close()
    }).catch(fail)
  }
  if (main.webContents.isLoadingMainFrame()) main.webContents.once('did-finish-load', retire)
  else retire()
}

/** No script or remote resource: this is only a visible, non-onboarding Keychain handoff. */
export function macUnlockWindowUrl(): string {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;width:100%;height:100%;background:#140a27;color:#f8f5ff;font:14px -apple-system,BlinkMacSystemFont,sans-serif}
body{display:grid;place-items:center;text-align:center}.mark{font-size:32px;color:#a467ff;margin-bottom:18px}
h1{font-size:18px;margin:0 0 10px}p{color:#bcb1ce;line-height:1.5;margin:0}</style></head>
<body><main><div class="mark" aria-hidden="true">◆</div><h1>Unlocking Métis</h1>
<p>Your encrypted profile is being opened securely.<br>Approve the macOS Keychain request if one appears.</p></main></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}
