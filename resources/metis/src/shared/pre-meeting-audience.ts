/**
 * Whether a meeting is outside the company, for the five-minute recap.
 * The company domain is the allowed email domain already stored in Settings → Meetings.
 * Nothing here is a tenant id, a client id, or a person's address.
 */

export interface RecapAudienceSettings {
  preMeetingRecapExternal?: boolean
  preMeetingRecapInternal?: boolean
}

/** The saved company domain, or null when that field is still empty. */
export function companyDomain(raw: string | null | undefined): string | null {
  const domain = (raw ?? '').trim().toLowerCase()
  return domain.length > 0 ? domain : null
}

/**
 * External when attendee domains are not the company domain.
 * An empty company domain treats the meeting as external until a domain is saved.
 * No attendee domains cannot be shown to be the company domain, so the meeting is external.
 * Internal only when every attendee domain is exactly that company domain.
 */
export function meetingIsExternal(
  attendeeDomains: readonly string[] | undefined,
  companyDomainRaw: string | null | undefined
): boolean {
  const company = companyDomain(companyDomainRaw)
  if (!company) return true
  const domains = (attendeeDomains ?? []).map((d) => d.trim().toLowerCase()).filter((d) => d.length > 0)
  if (domains.length === 0) return true
  return domains.some((d) => d !== company)
}

/** External reminders are on unless saved off. Internal reminders are off unless saved on. */
export function recapWanted(external: boolean, settings: RecapAudienceSettings): boolean {
  return external ? settings.preMeetingRecapExternal !== false : settings.preMeetingRecapInternal === true
}
