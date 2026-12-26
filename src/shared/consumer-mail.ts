/** Providers that hand out personal addresses under many country endings (outlook.fr, yahoo.com.br, live.ca). */
const REGIONAL = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|aol)\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/
/** Providers known by one address only: "me" or "proton" under another ending can be a real company. */
const EXACT: ReadonlySet<string> = new Set([
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'protonmail.ch'
])

/** A personal mailbox names no company. */
export function isConsumerMailDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase()
  return EXACT.has(host) || REGIONAL.test(host)
}
