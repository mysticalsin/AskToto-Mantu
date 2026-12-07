/**
 * Canonical Mantu Group and official brand domain classifier for external-meeting detection.
 * Verified against https://www.mantu.com/brands (Mantu parent + 12 official brands:
 * Amaris Consulting, LittleBig Connection, Portalia, Eleven VMS, Business at Work,
 * Valuement, Sollan, WEMEAN, Agence Mantu [agence.mantu.com], Arneo, Novelab, Revibe).
 * Pure, dependency-free, and safe to share across main, preload, and renderer.
 */

export const MANTU_BRAND_DOMAINS = [
  'mantu.com',
  'amaris.com',
  'littlebigconnection.com',
  'portalia.fr',
  'elevenvms.com',
  'b-a-w.com',
  'valuement.com',
  'sollan.com',
  'wemean.com',
  'arneo.io',
  'novelab.io',
  'revibe-events.com'
] as const

export interface ExternalAttendee {
  name: string
  email: string
  domain: string
}

export interface ExternalMeetingInfo {
  isExternal: boolean
  externalAttendees: ExternalAttendee[]
  externalDomains: string[]
}

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/
const RESOURCE_DOMAIN_SUFFIXES = ['resource.calendar.google.com', 'group.calendar.google.com']
const IGNORED_LOCAL_PARTS = ['noreply', 'no-reply', 'no_reply', 'donotreply', 'do-not-reply', 'mailer-daemon']

function normalizeDomain(input: string): string | null {
  const trimmed = input.trim().toLowerCase()
  if (!trimmed) return null
  const atIndex = trimmed.lastIndexOf('@')
  const rawDomain = atIndex >= 0 ? trimmed.slice(atIndex + 1) : trimmed
  const cleaned = rawDomain.replace(/\.+$/, '')
  if (!cleaned || !DOMAIN_RE.test(cleaned)) return null
  return cleaned
}

function matchesDomain(domain: string, root: string): boolean {
  return domain === root || domain.endsWith(`.${root}`)
}

/**
 * Returns true if the given email or bare domain belongs to Mantu Group, any of its brands,
 * or any of `extraOwnDomains` (exact match or subdomain).
 */
export function isInternalMantuDomain(domainOrEmail: string, extraOwnDomains?: readonly string[]): boolean {
  if (typeof domainOrEmail !== 'string') return false
  const domain = normalizeDomain(domainOrEmail)
  if (!domain) return false
  for (const brand of MANTU_BRAND_DOMAINS) {
    if (matchesDomain(domain, brand)) return true
  }
  if (extraOwnDomains) {
    for (const extra of extraOwnDomains) {
      if (typeof extra !== 'string') continue
      const normalized = normalizeDomain(extra)
      if (normalized && matchesDomain(domain, normalized)) return true
    }
  }
  return false
}

function isResourceOrAutomated(localPart: string, domain: string): boolean {
  if (
    IGNORED_LOCAL_PARTS.some(
      (prefix) =>
        localPart === prefix ||
        localPart.startsWith(`${prefix}+`) ||
        localPart.startsWith(`${prefix}.`) ||
        localPart.startsWith(`${prefix}-`)
    )
  ) {
    return true
  }
  if (localPart === 'calendar-notification' && domain === 'google.com') return true
  return RESOURCE_DOMAIN_SUFFIXES.some((suffix) => matchesDomain(domain, suffix))
}

function humanizeLocalPart(localPart: string): string {
  const parts = localPart
    .replace(/\+.*$/, '')
    .split(/[._-]+/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) return localPart
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ')
}

function resolveDisplayName(name: string | undefined, email: string, localPart: string): string {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (trimmed && trimmed.toLowerCase() !== email) return trimmed
  return humanizeLocalPart(localPart) || email
}

/**
 * Classifies whether a meeting has at least one external human attendee outside Mantu Group,
 * its brands, and `extraOwnDomains`. Ignores missing/malformed emails and calendar resource/noreply addresses.
 */
export function classifyExternalMeeting(
  attendees: readonly { name?: string; email?: string }[] | undefined,
  extraOwnDomains?: readonly string[]
): ExternalMeetingInfo {
  if (!Array.isArray(attendees) || attendees.length === 0) {
    return { isExternal: false, externalAttendees: [], externalDomains: [] }
  }

  const seenEmails = new Set<string>()
  const domainSet = new Set<string>()
  const externalAttendees: ExternalAttendee[] = []

  for (const attendee of attendees) {
    if (!attendee || typeof attendee.email !== 'string') continue
    const raw = attendee.email.trim()
    const atIndex = raw.indexOf('@')
    if (atIndex <= 0 || atIndex !== raw.lastIndexOf('@')) continue
    const localPart = raw.slice(0, atIndex).trim().toLowerCase()
    const domain = normalizeDomain(raw.slice(atIndex + 1))
    if (!localPart || /\s/.test(localPart) || !domain) continue
    if (isResourceOrAutomated(localPart, domain)) continue
    if (isInternalMantuDomain(domain, extraOwnDomains)) continue

    const email = `${localPart}@${domain}`
    if (seenEmails.has(email)) continue
    seenEmails.add(email)
    domainSet.add(domain)
    externalAttendees.push({
      name: resolveDisplayName(attendee.name, email, localPart),
      email,
      domain
    })
  }

  return {
    isExternal: externalAttendees.length > 0,
    externalAttendees,
    externalDomains: [...domainSet]
  }
}
