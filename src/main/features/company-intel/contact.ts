import { validContact } from './adapters'

/**
 * The contact address the SEC asks readers to give, read from the machine-level admin policy (`companyIntelContact`)
 * and nowhere else: not the person's settings, not their profile or mailbox. Empty when the policy is absent, unreadable
 * or not a plain address, which keeps the SEC source quiet. The one value besides a company's name and domain that
 * leaves in a request (docs/NETWORK-EGRESS.md).
 */
export function adminIntelContact(readAdmin: () => string | null): string {
  try {
    const raw = readAdmin()
    const value = raw ? (JSON.parse(raw) as { companyIntelContact?: unknown } | null)?.companyIntelContact : undefined
    const contact = typeof value === 'string' ? value.trim() : ''
    return validContact(contact) ? contact : ''
  } catch {
    return ''
  }
}
