/**
 * Privacy-by-design exclusion policy for Live Screen Intelligence.
 * Blocks password managers, private/incognito windows, password fields, and Métis's own windows
 * before any screen text is indexed, delta-diffed, or stored.
 */

export const DEFAULT_EXCLUDED_APPS: readonly string[] = [
  'com.mantu.asktoto',
  'com.mantu.asktoto.qa',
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

const PASSWORD_MANAGER_CHROME_RE = /\b(1password|bitwarden|keepassxc|keychain access|lastpass vault|dashlane|proton pass)\b/i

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

/**
 * Inspect top chrome/header OCR lines for private-browsing or password-manager indicators.
 * Essential on macOS where `watch-frontmost` reports `bundleId` + `localizedName` (e.g. "Google Chrome")
 * rather than the per-window AX title ("New Tab - Incognito").
 */
export function containsPrivateBrowserChrome(lines: readonly string[] | undefined): 'private-window' | 'excluded-app' | null {
  if (!lines || lines.length === 0) return null
  let checked = 0
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    checked += 1
    if (PRIVATE_WINDOW_RE.test(trimmed)) return 'private-window'
    if (checked <= 6 && PASSWORD_MANAGER_CHROME_RE.test(trimmed)) return 'excluded-app'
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
  const ocrReason = containsPrivateBrowserChrome(input.ocrLines)
  if (ocrReason) return { excluded: true, reason: ocrReason }
  return { excluded: false, reason: null }
}

export function isPasswordAccessibilityNode(role: string | undefined, label?: string, isPassword?: boolean): boolean {
  if (isPassword === true) return true
  if (role && PASSWORD_ROLE_RE.test(role)) return true
  if (label && /\b(password|mot de passe|passcode|secret key|api key|token)\b/i.test(label)) return true
  return false
}
