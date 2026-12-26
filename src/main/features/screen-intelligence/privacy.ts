/**
 * Privacy-by-design exclusion policy for Live Screen Intelligence.
 * Blocks password managers, private/incognito windows, and password fields before any
 * screen text is indexed, delta-diffed, or stored.
 *
 * NOTE: Métis's own bundle IDs (`com.mantu.asktoto*`) are intentionally NOT in `DEFAULT_EXCLUDED_APPS`:
 * clicking Capture Screen / Summarize Screen briefly focuses Métis, so excluding Métis globally broke
 * every interactive capture. Instead, background ambient ticks defer when Métis is focused (preserving
 * the underlying app's warm OCR cache), `liveScreenIntel` skips persisting self-focused captures when
 * content protection is off, and strict Incognito / password-manager chrome checks still run on OCR lines.
 */

export const DEFAULT_EXCLUDED_APPS: readonly string[] = [
  'com.1password.1password',
  'com.agilebits.onepassword7',
  'com.bitwarden.desktop',
  'com.apple.keychainaccess',
  'org.keepassxc.keepassxc',
  'com.lastpass.LastPass',
  'com.dashlane.Dashlane',
  'ch.protonmail.pass',
  '1password',
  'bitwarden',
  'keepassxc',
  'keepass',
  'keychain access',
  'lastpass',
  'dashlane',
  'proton pass'
]

const PRIVATE_WINDOW_RE =
  /\b(inprivate|incognito|you['’]?ve gone incognito|you are in incognito|private browsing|private window|tor browser|navigation priv[ée]e|fen[êe]tre priv[ée]e)\b/i

const BROWSER_APP_RE =
  /\b(chrome|safari|edge|edgemac|firefox|brave|arc|opera|vivaldi|orion|chromium|tor browser|browser)\b/i

const SELF_METIS_RE = /\b(com\.mantu\.asktoto(?:\.qa)?|metis(?:\s+qa)?|asktoto)\b/i

/**
 * Matches standalone password-manager vault window headers (e.g. "1Password", "1Password - Personal",
 * "Passwords.kdbx - KeePassXC", "Bitwarden Vault", "Keychain Access") without matching long prose sentences.
 */
const PASSWORD_MANAGER_HEADER_RE =
  /^(?:(?:unlock\s+)?(?:1password|bitwarden|keepassxc|keychain access|lastpass|dashlane|proton pass)(?:\s*[-—:|·]\s*[^\n]{1,40}|\s+(?:vault|personal|work|is\s+locked|locked|[\d.]+))?|[^\n]{1,40}\s*[-—:|·]\s*(?:1password|bitwarden|keepassxc|keychain access|lastpass|dashlane|proton pass))$/i

/** Strict Incognito/Private-browsing UI chrome & tab-title lines (safe to check even when Metis itself is frontmost). */
const STRICT_INCOGNITO_CHROME_RE =
  /^(?:incognito|inprivate|private browsing|private window|navigation priv[ée]e|fen[êe]tre priv[ée]e|you['’]?ve gone incognito|you are in incognito|you['’]?re browsing privately|you['’]?re browsing inprivate|new incognito tab|new inprivate tab|private browsing enabled|private browsing is on|inprivate browsing|tor browser)(?:\s*[-—:|·]\s*[^\n]{1,40})?$|[^\n]{1,60}\s*(?:[-—]\s*(?:incognito|inprivate|private browsing|private window|navigation priv[ée]e)|\(\s*(?:incognito|inprivate|private browsing|private window|navigation priv[ée]e)\s*\))$/i

/** Unambiguous browser private-browsing splash/banner sentences (often >80 chars on full-width displays). */
const STRICT_INCOGNITO_BANNER_RE =
  /\b(?:you['’]?ve gone incognito|you['’]?re browsing inprivate|you['’]?re browsing privately|pages you view in incognito|chrome won['’]?t save|close all (?:incognito|inprivate) windows|won['’]?t save your browsing history|microsoft edge deletes your browsing info)\b/i

const PASSWORD_ROLE_RE = /\b(axsecuretextfield|password|secret|passcode|pinfield)\b/i

export interface ScreenExclusionInput {
  appId?: string
  appName?: string
  windowTitle?: string
  ocrLines?: readonly string[]
  privateViewOn?: boolean
  privateWindow?: boolean
  extraExcludedApps?: readonly string[]
}

export interface ScreenExclusionVerdict {
  excluded: boolean
  reason: 'private-view' | 'private-window' | 'excluded-app' | null
}

function normalizeId(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

export function isBrowserTarget(appId?: string, appName?: string): boolean {
  const combined = `${appId ?? ''} ${appName ?? ''}`.trim()
  return combined.length > 0 && BROWSER_APP_RE.test(combined)
}

export function isSelfMetisTarget(appId?: string, appName?: string): boolean {
  const combined = `${appId ?? ''} ${appName ?? ''}`.trim()
  return combined.length === 0 || SELF_METIS_RE.test(combined)
}

/**
 * Inspect top chrome/header OCR lines for private-browsing or password-manager indicators.
 * - On web browsers: any PRIVATE_WINDOW_RE match in top 12 lines blocks capture.
 * - When Metis itself is frontmost (Capture Screen / Summarize Screen click) or foreground app is unknown:
 *   strict browser-chrome / window-title markers still block Incognito/InPrivate and password-manager vaults
 *   sitting behind the Metis bar, while prose in IDEs/docs/chats is never falsely blocked.
 */
export function containsPrivateBrowserChrome(
  lines: readonly string[] | undefined,
  appId?: string,
  appName?: string
): 'private-window' | 'excluded-app' | null {
  if (!lines || lines.length === 0) return null
  const browser = isBrowserTarget(appId, appName)
  const selfOrUnknown = isSelfMetisTarget(appId, appName)
  let checked = 0
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    checked += 1
    if (browser && PRIVATE_WINDOW_RE.test(trimmed)) return 'private-window'
    if (selfOrUnknown && trimmed.length <= 80 && STRICT_INCOGNITO_CHROME_RE.test(trimmed)) return 'private-window'
    if (selfOrUnknown && trimmed.length <= 320 && STRICT_INCOGNITO_BANNER_RE.test(trimmed)) return 'private-window'
    if (checked <= 8 && trimmed.length <= 72 && PASSWORD_MANAGER_HEADER_RE.test(trimmed)) return 'excluded-app'
    if (checked >= 12) break
  }
  return null
}

export function isSensitiveScreenTarget(input: ScreenExclusionInput): ScreenExclusionVerdict {
  if (input.privateViewOn) return { excluded: true, reason: 'private-view' }
  if (input.privateWindow) return { excluded: true, reason: 'private-window' }
  const title = (input.windowTitle ?? '').trim()
  if (title && PRIVATE_WINDOW_RE.test(title)) return { excluded: true, reason: 'private-window' }

  const appId = normalizeId(input.appId)
  const appName = normalizeId(input.appName)
  const extra = (input.extraExcludedApps ?? []).map(normalizeId).filter(Boolean)
  const candidates = [appId, appName].filter(Boolean)

  for (const candidate of candidates) {
    if (DEFAULT_EXCLUDED_APPS.some((ex) => candidate === ex || candidate.includes(ex))) {
      return { excluded: true, reason: 'excluded-app' }
    }
    if (extra.some((ex) => candidate === ex || candidate.includes(ex))) {
      return { excluded: true, reason: 'excluded-app' }
    }
  }
  const ocrReason = containsPrivateBrowserChrome(input.ocrLines, input.appId, input.appName)
  if (ocrReason) return { excluded: true, reason: ocrReason }
  return { excluded: false, reason: null }
}

export function isPasswordAccessibilityNode(role: string | undefined, label?: string, isPassword?: boolean): boolean {
  if (isPassword === true) return true
  if (role && PASSWORD_ROLE_RE.test(role)) return true
  if (label && /\b(password|mot de passe|passcode|secret key|api key|token)\b/i.test(label)) return true
  return false
}
