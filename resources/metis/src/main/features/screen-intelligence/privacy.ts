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
  /\b(inprivate|incognito|private browsing|private window|navigation priv[ée]e|fen[êe]tre priv[ée]e)\b/i

const PASSWORD_ROLE_RE = /\b(axsecuretextfield|password|secret|passcode|pinfield)\b/i

export interface ScreenExclusionInput {
  appId?: string
  appName?: string
  windowTitle?: string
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
  return { excluded: false, reason: null }
}

export function isPasswordAccessibilityNode(role: string | undefined, label?: string, isPassword?: boolean): boolean {
  if (isPassword === true) return true
  if (role && PASSWORD_ROLE_RE.test(role)) return true
  if (label && /\b(password|mot de passe|passcode|secret key|api key|token)\b/i.test(label)) return true
  return false
}
