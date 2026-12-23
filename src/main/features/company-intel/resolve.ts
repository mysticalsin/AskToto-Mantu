/**
 * resolve.ts: who is the company on the other side of the call. Pure: no network, no model, nothing asked of the
 * person. It reads the calendar event (title, the attendee domains outside the owner's own organisation), the names of
 * the people on the call and the company names the transcript mentioned, and answers one `CompanyRef` with a
 * confidence, or null. Below the minimum confidence the answer is null: no lookup is made on a guess.
 */
import { isInternalMantuDomain } from '@shared/mantu-domains'
import { INTEL_MIN_CONFIDENCE, type CompanyRef } from '@shared/live-coach/company-intel'

export interface ResolveInput {
  /** The calendar event's title. Read here, never sent anywhere. */
  title: string
  /** Attendee and organiser addresses or bare domains. Only the domain part is read. */
  attendeeDomains: readonly string[]
  /** The owner's own organisation: its domain, or the domains of its group. */
  ownDomains: readonly string[]
  /** People on the call: a person's name is never a company. */
  participantNames?: readonly string[]
  /** Company names the transcript mentioned, as names only. */
  mentions?: readonly string[]
}

const TWO_PART_ENDINGS = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.au',
  'co.nz',
  'co.jp',
  'com.br',
  'co.in',
  'com.sg',
  'co.za',
  'com.mx',
  'com.tr',
  'com.cn',
  'com.hk'
])
const PUBLIC_MAIL = new Set([
  'gmail',
  'googlemail',
  'outlook',
  'hotmail',
  'live',
  'yahoo',
  'icloud',
  'me',
  'msn',
  'aol',
  'proton',
  'protonmail',
  'gmx',
  'orange',
  'free',
  'wanadoo',
  'sfr',
  'laposte',
  'qq',
  '163',
  'yandex',
  'mail'
])
const COUNTRY_ENDINGS: Record<string, string> = {
  uk: 'GB',
  fr: 'FR',
  de: 'DE',
  es: 'ES',
  it: 'IT',
  nl: 'NL',
  be: 'BE',
  ch: 'CH',
  ie: 'IE',
  se: 'SE',
  no: 'NO',
  dk: 'DK',
  fi: 'FI',
  pt: 'PT',
  pl: 'PL',
  ca: 'CA',
  au: 'AU',
  nz: 'NZ',
  jp: 'JP',
  br: 'BR',
  in: 'IN',
  sg: 'SG',
  za: 'ZA',
  mx: 'MX',
  cn: 'CN',
  hk: 'HK',
  ma: 'MA',
  tn: 'TN'
}
const LEGAL_ENDING =
  /\s+(inc|corp|corporation|ltd|limited|llc|gmbh|sas|sa|plc|ag|nv|bv|group|holdings|technologies|systems)\.?$/i
const EXCHANGE_TICKER = /\b(?:NASDAQ|NYSE|AMEX|LSE|EPA|ETR|TSE|TSX|ASX|HKEX|SGX)\s*:\s*([A-Z][A-Z.]{0,5})\b/

export const MIN_NAME_CHARS = 2
const MAX_NAME_WORDS = 6

/** True when `name` can only be a company name: short, plain, no address, no link, no line break. */
export function validCompanyName(name: string): boolean {
  const n = name.trim()
  return (
    n.length >= MIN_NAME_CHARS &&
    n.length <= 80 &&
    n.split(/\s+/).length <= MAX_NAME_WORDS &&
    /^[\p{L}\p{N}][\p{L}\p{N} &.,'’()+-]*$/u.test(n)
  )
}

const squash = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '')

function hostOf(entry: string): string | null {
  const at = entry.lastIndexOf('@')
  const host = (at >= 0 ? entry.slice(at + 1) : entry).trim().toLowerCase().replace(/\.$/, '')
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) ? host : null
}

/** `mail.acme.co.uk` gives `acme.co.uk`. */
export function registrableDomain(host: string): string {
  const labels = host.split('.')
  const last2 = labels.slice(-2).join('.')
  return labels.slice(TWO_PART_ENDINGS.has(last2) ? -3 : -2).join('.')
}

const labelOf = (domain: string): string => domain.split('.')[0] ?? domain

function nameFromLabel(label: string): string {
  return label
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

function countryOf(domain: string): string | null {
  const labels = domain.split('.')
  return COUNTRY_ENDINGS[labels[labels.length - 1] ?? ''] ?? null
}

const stem = (name: string): string => name.replace(LEGAL_ENDING, '').trim()

interface Candidate {
  name: string
  domain: string | null
  weight: number
}

export function resolveCompany(input: ResolveInput): CompanyRef | null {
  const own = new Set(
    input.ownDomains
      .map((d) => hostOf(d))
      .filter((h): h is string => h !== null)
      .map(registrableDomain)
  )
  const title = squash(input.title)
  const people = new Set((input.participantNames ?? []).map(squash).filter(Boolean))
  const mentions = (input.mentions ?? []).filter(validCompanyName)
  const ticker = EXCHANGE_TICKER.exec(input.title)?.[1]?.replace(/\.$/, '') ?? null
  const mentionedStems = mentions.map((m) => squash(stem(m)))

  const counts = new Map<string, number>()
  for (const entry of input.attendeeDomains) {
    const host = hostOf(entry)
    if (!host) continue
    const domain = registrableDomain(host)
    if (own.has(domain) || isInternalMantuDomain(host) || PUBLIC_MAIL.has(labelOf(domain))) continue
    counts.set(domain, (counts.get(domain) ?? 0) + 1)
  }
  const candidates: Candidate[] = [...counts].map(([domain, weight]) => ({
    name: nameFromLabel(labelOf(domain)),
    domain,
    weight
  }))

  const inTitle = (c: Candidate): boolean => {
    const s = squash(c.name)
    return s.length >= 3 && title.includes(s)
  }
  const confidenceOf = (c: Candidate): number => {
    const heard = mentionedStems.includes(squash(c.name))
    if (inTitle(c)) return heard ? 0.95 : 0.92
    return heard ? 0.9 : 0.75
  }

  let pick: { ref: Omit<CompanyRef, 'confidence'>; confidence: number } | null = null
  const byTitle = candidates.filter(inTitle)
  const sorted = [...candidates].sort((a, b) => b.weight - a.weight)
  const chosen =
    byTitle.length === 1
      ? byTitle[0]
      : byTitle.length > 1
        ? undefined
        : candidates.length === 1 || (sorted[0] && sorted[0].weight > (sorted[1]?.weight ?? 0))
          ? sorted[0]
          : undefined
  if (chosen) {
    pick = {
      ref: {
        name: chosen.name,
        domain: chosen.domain,
        country: chosen.domain ? countryOf(chosen.domain) : null,
        ticker
      },
      confidence: confidenceOf(chosen)
    }
  } else if (candidates.length === 0) {
    // No outside domain: a company named in the title AND heard in the call is the only thing left, and only just enough.
    const hit = mentions.find((m) => {
      const s = squash(stem(m))
      return s.length >= 3 && title.includes(s)
    })
    if (hit) pick = { ref: { name: hit, domain: null, country: null, ticker }, confidence: 0.75 }
  }
  if (!pick || pick.confidence < INTEL_MIN_CONFIDENCE) return null
  if (people.has(squash(pick.ref.name)) || !validCompanyName(pick.ref.name)) return null
  return { ...pick.ref, confidence: pick.confidence }
}
