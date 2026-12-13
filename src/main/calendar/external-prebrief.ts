import type { AccountEntity, DealEntity, PersonEntity } from '@shared/brain'
import { ExternalPreBriefPayloadSchema, type ExternalPreBriefPayload } from '@shared/external-prebrief'
import type { CalendarEvent, Settings } from '@shared/ipc'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import type { ExternalMeetingInfo } from '@shared/mantu-domains'
import { MONID_PREBRIEF_TIMEOUT_MS, type MonidMeetingPrepResult } from '@shared/monid-prep'
import { readAliasMap } from '../brain/corrections'
import { readConfidentialMeetings } from '../brain/publish'
import { loadAccount, loadDeal, loadEntitySlugs, loadPerson } from '../brain/store'
import { orgOfAddress } from '../calendar'
import {
  assembleCoachContext,
  resolveCoachAccount,
  type CoachContextLibrary,
  type CoachContextQuery
} from '../features/live-coach/meeting-context'
import { getPublishedSettingsObservation } from '../settings-observation'

export const EXTERNAL_PREBRIEF_TIMEOUT_MS = 1_500

export type ExternalPreBriefEnricher = (
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  company: string,
  signal: AbortSignal
) => Promise<MonidMeetingPrepResult | null>

let registeredEnricher: ExternalPreBriefEnricher | null = null

/** Registers an opt-in Monid enricher for T-5m external pre-briefs. Null keeps pre-brief strictly on-device. */
export function setExternalPreBriefEnricher(enricher: ExternalPreBriefEnricher | null): void {
  registeredEnricher = enricher
}

const MAX_ACCOUNTS = 200
const MAX_PEOPLE = 8
const MAX_DEALS = 6
const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'msn.com',
  'proton.me',
  'protonmail.com'
])
const MULTI_PART_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'])

export type ExternalPreBriefContextLoader = (
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo
) => Promise<CoachMeetingContext>

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

function readableSettings(): Settings | null {
  const published = getPublishedSettingsObservation()
  return published?.readable === true ? published.settings : null
}

function readAccountAliases(settings: Settings): Map<string, string> {
  const out = new Map<string, string>()
  try {
    for (const [key, entry] of readAliasMap(settings)) {
      if (entry.kind === 'account' && entry.id) out.set(key, entry.id)
    }
  } catch {
    return out
  }
  return out
}

function domainToLabel(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean)
  if (parts.length === 0) return ''
  // Pick the registrable org label (handles multi-part ccTLDs like barclays.co.uk -> barclays).
  const candidate =
    parts.length >= 3 && parts[parts.length - 1].length === 2 && MULTI_PART_SECOND_LEVEL.has(parts[parts.length - 2])
      ? parts[parts.length - 3]
      : parts.length >= 2
        ? parts[parts.length - 2]
        : parts[0]
  if (!candidate) return ''
  return candidate
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function inferCompanyName(ev: CalendarEvent, externalInfo: ExternalMeetingInfo): string {
  const nonPublicDomain = externalInfo.externalDomains.find((d) => !PUBLIC_EMAIL_DOMAINS.has(d))
  if (nonPublicDomain) {
    const label = domainToLabel(nonPublicDomain)
    if (label) return clip(label, 80)
  }
  const subject = ev.subject.trim()
  return subject ? clip(subject, 80) : 'External contact'
}

/**
 * Loads on-device Brain context for an upcoming external meeting.
 * Reads only local Brain entity files (no network calls); confidential meetings are excluded.
 */
export async function loadExternalPreBriefContext(
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  ownDomains: readonly string[] = []
): Promise<CoachMeetingContext> {
  const settings = readableSettings()
  if (!settings) return { kind: 'unavailable' }

  const slugs = (await loadEntitySlugs(settings, 'account')).slice(0, MAX_ACCOUNTS)
  const loaded = (await Promise.all(slugs.map((slug) => loadAccount(settings, slug)))).filter(
    (account): account is AccountEntity => account !== null
  )
  const orgs = [
    ...new Set(
      externalInfo.externalAttendees.map((a) => orgOfAddress(a.email)).filter((org): org is string => org !== null)
    )
  ]
  const query: CoachContextQuery = {
    title: ev.subject,
    orgs,
    domains: externalInfo.externalDomains,
    ownDomains: [...ownDomains]
  }
  const hiddenFiles = await readConfidentialMeetings(settings).catch(() => new Set<string>())
  const library: CoachContextLibrary = {
    accounts: loaded.map((account) => ({
      id: account.id,
      name: account.name,
      aliases: account.aliases,
      sector: account.sector
    })),
    peopleByAccount: {},
    dealsByAccount: {},
    meetingsByAccount: {},
    followUpsByAccount: {},
    wins: loaded.flatMap((account) =>
      account.win_reasons
        .filter((win) => win.statement.trim())
        .map((win) => ({
          accountId: account.id,
          sector: account.sector,
          text: win.statement,
          source: account.meetings.find((item) => item.file === win.meeting)?.title || account.name
        }))
    ),
    hiddenFiles,
    aliasToAccount: readAccountAliases(settings)
  }
  const matched = resolveCoachAccount(library.accounts, query, library.aliasToAccount)
  const account = matched ? loaded.find((item) => item.id === matched.id) : undefined
  if (account) {
    const [peopleRaw, dealsRaw] = await Promise.all([
      Promise.all(account.people.slice(0, MAX_PEOPLE).map((slug) => loadPerson(settings, slug))),
      Promise.all(account.deals.slice(0, MAX_DEALS).map((slug) => loadDeal(settings, slug)))
    ])
    const people = peopleRaw.filter((p): p is PersonEntity => p !== null)
    const deals = dealsRaw.filter((d): d is DealEntity => d !== null)
    library.peopleByAccount = {
      [account.id]: people.map((p) => ({ name: p.name, role: p.role }))
    }
    library.dealsByAccount = {
      [account.id]: deals.map((d) => ({ name: d.name, stage: d.stage, outcome: d.outcome }))
    }
    library.meetingsByAccount = { [account.id]: account.meetings }
    library.followUpsByAccount = {
      [account.id]: [...people.flatMap((p) => p.commitments), ...deals.flatMap((d) => d.commitments)]
        .filter((c) => c.status === 'open' && c.text.trim())
        .map((c) => ({ meetingFile: c.meeting, text: c.text }))
    }
  }
  return assembleCoachContext(library, query, null)
}

async function runWithTimeout(
  loader: ExternalPreBriefContextLoader,
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  timeoutMs: number
): Promise<CoachMeetingContext> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => loader(ev, externalInfo))
        .catch((): CoachMeetingContext => ({ kind: 'unavailable' })),
      new Promise<CoachMeetingContext>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'unavailable' }), timeoutMs)
      })
    ])
  } catch {
    return { kind: 'unavailable' }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function normalizedName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

async function runEnricherWithTimeout(
  enricher: ExternalPreBriefEnricher,
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  company: string,
  timeoutMs: number
): Promise<MonidMeetingPrepResult | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => enricher(ev, externalInfo, company, controller.signal))
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve(null)
        }, timeoutMs)
      })
    ])
  } catch {
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Builds the 5-minute external pre-meeting recap payload from calendar attendees and on-device Brain context,
 * plus optional opt-in Monid.ai LinkedIn/company enrichment when configured and enabled.
 * Never throws and never blocks past the timeout budgets.
 */
export async function buildExternalPreBrief(
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  loadContext: ExternalPreBriefContextLoader,
  nowMs: number = Date.now(),
  enricher: ExternalPreBriefEnricher | null = registeredEnricher
): Promise<ExternalPreBriefPayload> {
  const ctx = await runWithTimeout(loadContext, ev, externalInfo, EXTERNAL_PREBRIEF_TIMEOUT_MS)

  const startMs = Date.parse(ev.start)
  const minutesUntil = Number.isFinite(startMs) ? Math.max(0, Math.min(60, Math.round((startMs - nowMs) / 60_000))) : 5

  const roleByName = new Map<string, string>()
  if (ctx.kind === 'ready') {
    for (const person of ctx.people) {
      if (person.role && person.role.trim()) {
        roleByName.set(normalizedName(person.name), clip(person.role, 120))
      }
    }
  }

  const company =
    ctx.kind === 'ready' || ctx.kind === 'none' ? clip(ctx.company, 120) : inferCompanyName(ev, externalInfo)

  const enriched = enricher
    ? await runEnricherWithTimeout(enricher, ev, externalInfo, company, MONID_PREBRIEF_TIMEOUT_MS)
    : null

  const enrichedPeople = enriched ? enriched.people.filter((p) => p.sources.length > 0) : []
  const enrichedByName = new Map<string, MonidMeetingPrepResult['people'][number]>()
  for (const p of enrichedPeople) {
    enrichedByName.set(normalizedName(p.name), p)
  }

  const attendees = externalInfo.externalAttendees.slice(0, 12).map((attendee, idx) => {
    const positional =
      enriched && idx < enriched.people.length && enriched.people[idx].sources.length > 0
        ? enriched.people[idx]
        : undefined
    const monid = enrichedByName.get(normalizedName(attendee.name)) ?? positional
    const brainRole = roleByName.get(normalizedName(attendee.name)) ?? null
    const role = brainRole ?? (monid?.title ? clip(monid.title, 120) : null)
    const firstPast = monid?.pastRoles[0]
    const pastRole = firstPast ? clip(`${firstPast.title} at ${firstPast.company}`, 180) : null
    return {
      name: clip(attendee.name, 120),
      role,
      domain: clip(attendee.domain, 120),
      ...(monid?.headline ? { headline: clip(monid.headline, 240) } : {}),
      ...(monid?.seniority ? { seniority: clip(monid.seniority, 80) } : {}),
      ...(monid?.linkedinUrl ? { linkedinUrl: clip(monid.linkedinUrl, 300) } : {}),
      ...(pastRole ? { pastRole } : {})
    }
  })

  const rawCompanySnapshot = enriched?.company
    ? {
        industry: enriched.company.industry ? clip(enriched.company.industry, 120) : null,
        companySize:
          enriched.company.employeeCount != null
            ? `${enriched.company.employeeCount.toLocaleString('en-US')} employees`
            : enriched.company.companySize
              ? clip(enriched.company.companySize, 60)
              : null,
        headquarters: enriched.company.headquarters ? clip(enriched.company.headquarters, 140) : null,
        linkedinUrl: enriched.company.linkedinUrl ? clip(enriched.company.linkedinUrl, 300) : null,
        techStack: enriched.company.techStack.slice(0, 6).map((t) => clip(t, 60)),
        latestPost: enriched.company.recentPosts[0]?.text ? clip(enriched.company.recentPosts[0].text, 240) : null
      }
    : undefined
  const companySnapshot =
    rawCompanySnapshot &&
    (rawCompanySnapshot.industry ||
      rawCompanySnapshot.companySize ||
      rawCompanySnapshot.headquarters ||
      rawCompanySnapshot.linkedinUrl ||
      rawCompanySnapshot.techStack.length > 0 ||
      rawCompanySnapshot.latestPost)
      ? rawCompanySnapshot
      : undefined

  const deals =
    ctx.kind === 'ready'
      ? ctx.deals.slice(0, 2).map((deal) => ({
          name: clip(deal.name, 160),
          stage: clip(deal.stage, 80)
        }))
      : []

  const latestMeeting = ctx.kind === 'ready' ? (ctx.meetings[0] ?? null) : null
  const lastMeeting = latestMeeting
    ? {
        date: clip(latestMeeting.date, 40),
        recap: clip(latestMeeting.recap, 200),
        followUps: latestMeeting.followUps.slice(0, 2).map((item) => clip(item, 200))
      }
    : null

  const win = ctx.kind === 'ready' && ctx.wins[0]?.text ? clip(ctx.wins[0].text, 240) : null
  const hasHistory =
    deals.length > 0 || lastMeeting !== null || win !== null || ctx.kind === 'ready' || companySnapshot !== undefined
  const fallbackLine = hasHistory ? null : clip(`First tracked meeting with ${company}`, 180)

  return ExternalPreBriefPayloadSchema.parse({
    meetingKey: clip(`${ev.subject}@${ev.start}`, 300),
    subject: clip(ev.subject || 'Upcoming meeting', 240),
    startIso: clip(ev.start || new Date(nowMs + 5 * 60_000).toISOString(), 64),
    minutesUntil,
    company: enriched?.company?.name ? clip(enriched.company.name, 120) : company,
    externalDomains: externalInfo.externalDomains.slice(0, 20).map((d) => clip(d, 120)),
    attendees,
    deals,
    lastMeeting,
    win,
    fallbackLine,
    ...(companySnapshot ? { companySnapshot } : {})
  })
}

/**
 * Concise 2-line OS notification fallback when the overlay window is hidden.
 */
export function externalPreBriefNotificationText(payload: ExternalPreBriefPayload): string {
  const shown = payload.attendees.slice(0, 3).map((a) => (a.role ? `${a.name} (${a.role})` : a.name))
  const extra = payload.attendees.length > 3 ? ` +${payload.attendees.length - 3}` : ''
  const line1 = shown.length > 0 ? `With ${shown.join(', ')}${extra}` : payload.company

  const topDeal = payload.deals[0]
  let line2 = ''
  if (topDeal) {
    line2 = topDeal.stage ? `Open deal: ${topDeal.name} (${topDeal.stage})` : `Open deal: ${topDeal.name}`
  } else if (payload.lastMeeting) {
    line2 = `Last meeting (${payload.lastMeeting.date}): ${clip(payload.lastMeeting.recap, 90)}`
  } else if (payload.win) {
    line2 = clip(payload.win, 100)
  } else if (payload.fallbackLine) {
    line2 = payload.fallbackLine
  }

  return line2 ? `${line1}\n${line2}` : line1
}
