import { isConsumerMailDomain } from '@shared/consumer-mail'
import type { AccountEntity, DealEntity, PersonEntity } from '@shared/brain'
import { ExternalPreBriefPayloadSchema, UNKNOWN_COMPANY, type ExternalPreBriefPayload } from '@shared/external-prebrief'
import type { CalendarEvent, Settings } from '@shared/ipc'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import type { ExternalMeetingInfo } from '@shared/mantu-domains'
import type { AutoFilingRule, RecapTemplate, VoiceMemoRecord } from '@shared/meeting-workflows'
import { MONID_PREBRIEF_TIMEOUT_MS, type MonidMeetingPrepResult } from '@shared/monid-prep'
import { loadAliasMap } from '../brain/alias-map-load'
import type { AliasMap } from '../brain/corrections'
import { readConfidentialMeetingsMemo } from '../brain/confidential-memo'
import { loadAccount, loadDeal, loadEntitySlugs, loadPerson } from '../brain/store'
import { loadMembers } from '../brain/account-members'
import { shownClaim } from '../brain/shown-claim'
import { isUsersEntry } from '../brain/who-said'
import { orgOfAddress } from '../calendar'
import { noticeSubject } from './notice-subject'
import {
  assembleCoachContext,
  resolveCoachAccount,
  type CoachContextLibrary,
  type CoachContextQuery
} from '../features/live-coach/meeting-context'
import { resolveAutoFiling } from '../features/meetings/meeting-auto-filer'
import { BUILT_IN_RECAP_TEMPLATES, matchRecapTemplate } from '../features/meetings/recap-templates'
import { getPublishedSettingsObservation } from '../settings-observation'

export const EXTERNAL_PREBRIEF_TIMEOUT_MS = 1_500

export type ExternalPreBriefEnricher = (
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  company: string,
  signal: AbortSignal
) => Promise<MonidMeetingPrepResult | null>

let registeredEnricher: ExternalPreBriefEnricher | null = null

/** Registers an opt-in Monid enricher for T-10m external pre-briefs. Null keeps pre-brief strictly on-device. */
export function setExternalPreBriefEnricher(enricher: ExternalPreBriefEnricher | null): void {
  registeredEnricher = enricher
}

const MAX_ACCOUNTS = 200
const MAX_PEOPLE = 8
const MAX_DEALS = 6
/** Consumer mail domains name no company, so the pre-brief never derives a company name from one. */
export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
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

function accountAliases(names: AliasMap): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, entry] of names) {
    if (entry.kind === 'account' && entry.id) out.set(key, entry.id)
  }
  return out
}

function domainToLabel(domain: string): string {
  const parts = domain
    .trim()
    .toLowerCase()
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean)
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
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function inferCompanyName(externalInfo: ExternalMeetingInfo): string {
  const nonPublicDomain = externalInfo.externalDomains.find((d) => {
    const cleanDomain = d.trim().toLowerCase()
    return cleanDomain.length > 0 && !PUBLIC_EMAIL_DOMAINS.has(cleanDomain) && !isConsumerMailDomain(cleanDomain)
  })
  if (nonPublicDomain) {
    const label = clip(domainToLabel(nonPublicDomain), 80)
    if (label) return label
  }
  // Unknown is said as unknown: a meeting subject is never a company name (it also goes to outside lookups).
  return UNKNOWN_COMPANY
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
  // A failed check rejects: the loader's caller then shows the brief without the brain.
  const hiddenFiles = await readConfidentialMeetingsMemo(settings)
  // Shown only: without the map a renamed or merged name is not matched, so less is shown.
  const names = await loadAliasMap(settings).catch((): AliasMap => new Map())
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
    aliasToAccount: accountAliases(names)
  }
  const matched = resolveCoachAccount(library.accounts, query, library.aliasToAccount)
  const account = matched ? loaded.find((item) => item.id === matched.id) : undefined
  if (account) {
    const [people, deals] = await Promise.all([
      loadMembers(account.people.slice(0, MAX_PEOPLE), 'person', names, (slug) => loadPerson(settings, slug)),
      loadMembers(account.deals.slice(0, MAX_DEALS), 'deal', names, (slug) => loadDeal(settings, slug))
    ])
    library.peopleByAccount = {
      [account.id]: people
        .filter((p) => !isUsersEntry(p, settings))
        .map((p) => ({ name: p.name, role: shownClaim(p.role, p.role_provenance) }))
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

export interface ExternalPreBriefEnrichment {
  templates?: readonly RecapTemplate[]
  filingRules?: readonly AutoFilingRule[]
  memos?: readonly VoiceMemoRecord[]
  enricher?: ExternalPreBriefEnricher | null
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

function matchRelevantMemos(
  memos: readonly VoiceMemoRecord[] | undefined,
  company: string,
  attendeeNames: readonly string[],
  subject: string
): Array<{ id: string; title: string; snippet: string }> {
  if (!memos || memos.length === 0) return []
  // Whole words only: the name "Ann" is not found inside "annual".
  const needles = [company === UNKNOWN_COMPANY ? '' : company, ...attendeeNames, subject]
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 3)
    .map((s) => new RegExp(`(?<![\\p{L}\\p{N}])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u'))
  if (needles.length === 0) return []
  const hits: Array<{ id: string; title: string; snippet: string }> = []
  for (const memo of memos) {
    const hay = `${memo.title} ${memo.transcript} ${memo.tags.join(' ')}`.toLowerCase()
    if (needles.some((needle) => needle.test(hay))) {
      hits.push({
        id: clip(memo.id, 120),
        title: clip(memo.title || 'Voice note', 120),
        snippet: clip(memo.transcript, 160)
      })
      if (hits.length >= 2) break
    }
  }
  return hits
}

/**
 * Builds the 10-minute external pre-meeting recap payload from calendar attendees, on-device Brain context,
 * matched recap template, auto-filing target, and relevant voice memos.
 * Never throws and never blocks past `EXTERNAL_PREBRIEF_TIMEOUT_MS`.
 */
export async function buildExternalPreBrief(
  ev: CalendarEvent,
  externalInfo: ExternalMeetingInfo,
  loadContext: ExternalPreBriefContextLoader,
  nowMs: number = Date.now(),
  enrichmentOrEnricher?: ExternalPreBriefEnrichment | ExternalPreBriefEnricher | null
): Promise<ExternalPreBriefPayload> {
  const enrichment: ExternalPreBriefEnrichment | undefined =
    typeof enrichmentOrEnricher === 'function' || enrichmentOrEnricher === null
      ? { enricher: enrichmentOrEnricher }
      : enrichmentOrEnricher
  const enricher = enrichment?.enricher !== undefined ? enrichment.enricher : registeredEnricher
  const ctx = await runWithTimeout(loadContext, ev, externalInfo, EXTERNAL_PREBRIEF_TIMEOUT_MS)

  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const startMs = Date.parse(ev.start)
  const minutesUntil = Number.isFinite(startMs)
    ? Math.max(0, Math.min(60, Math.round((startMs - safeNowMs) / 60_000)))
    : 10

  const roleByName = new Map<string, string>()
  if (ctx.kind === 'ready') {
    for (const person of ctx.people) {
      if (person.role && person.role.trim()) {
        roleByName.set(normalizedName(person.name), clip(person.role, 120))
      }
    }
  }

  const ctxCompany = ctx.kind === 'ready' || ctx.kind === 'none' ? clip(ctx.company, 120) : ''
  // The card and its notice can be seen by others: the same rule as every notice for what may be named.
  const subject = ev.subject.trim() || 'Upcoming meeting'
  const shownSubject = noticeSubject({ ...ev, subject })
  // A company the brain does not hold is guessed from the title's words, so it goes where the title goes.
  const guessHidden = shownSubject !== subject && ctx.kind !== 'ready'
  const baseCompany = (guessHidden ? '' : ctxCompany) || inferCompanyName(externalInfo)

  const monid =
    enricher && externalInfo.externalAttendees.length > 0
      ? await runEnricherWithTimeout(
          enricher,
          ev,
          externalInfo,
          // A guessed company can carry words of the meeting subject: only an account name or the domain goes out.
          ctx.kind === 'ready' ? ctxCompany : inferCompanyName(externalInfo),
          MONID_PREBRIEF_TIMEOUT_MS
        )
      : null

  const company = monid?.company?.name?.trim() ? clip(monid.company.name, 120) : baseCompany

  const monidByName = new Map<string, MonidMeetingPrepResult['people'][number]>()
  if (monid) {
    for (const p of monid.people) {
      if (p.name) monidByName.set(normalizedName(p.name), p)
    }
  }

  const attendees = externalInfo.externalAttendees
    .slice(0, 12)
    .map((attendee) => {
      const domain = clip(attendee.domain, 120)
      if (!domain) return null
      const m = monidByName.get(normalizedName(attendee.name)) ?? null
      const localRole = roleByName.get(normalizedName(attendee.name)) ?? null
      const bestRole = localRole ?? (m?.title?.trim() ? clip(m.title, 120) : null)
      const pastEntry = m?.pastRoles?.[0]
      const pastLabel = pastEntry
        ? [pastEntry.title, pastEntry.company ? `at ${pastEntry.company}` : ''].filter(Boolean).join(' ')
        : ''
      const past = pastLabel ? clip(pastLabel, 180) : null
      return {
        name: clip(m?.name?.trim() || attendee.name, 120) || 'Attendee',
        role: bestRole,
        domain,
        ...(m?.headline ? { headline: clip(m.headline, 240) } : {}),
        ...(m?.seniority ? { seniority: clip(m.seniority, 80) } : {}),
        ...(m?.linkedinUrl ? { linkedinUrl: clip(m.linkedinUrl, 300) } : {}),
        ...(past ? { pastRole: past } : {})
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const formattedCompanySize =
    monid?.company && typeof monid.company.employeeCount === 'number' && monid.company.employeeCount > 0
      ? clip(`${monid.company.employeeCount.toLocaleString('en-US')} employees`, 60)
      : monid?.company?.companySize
        ? clip(monid.company.companySize, 60)
        : null

  const companySnapshot = monid?.company
    ? {
        industry: monid.company.industry ? clip(monid.company.industry, 120) : null,
        companySize: formattedCompanySize,
        headquarters: monid.company.headquarters ? clip(monid.company.headquarters, 140) : null,
        linkedinUrl: monid.company.linkedinUrl ? clip(monid.company.linkedinUrl, 300) : null,
        techStack: monid.company.techStack.slice(0, 6).map((t) => clip(t, 60)),
        latestPost: monid.company.recentPosts[0]?.text ? clip(monid.company.recentPosts[0].text, 240) : null
      }
    : null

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
  const matchedTemplate = matchRecapTemplate(ev.subject || '', enrichment?.templates ?? BUILT_IN_RECAP_TEMPLATES)
  const suggestedTemplate = matchedTemplate
    ? { id: clip(matchedTemplate.id, 80), name: clip(matchedTemplate.name, 80) }
    : null
  const filed =
    enrichment?.filingRules && enrichment.filingRules.length > 0
      ? resolveAutoFiling(
          {
            title: ev.subject || '',
            attendees: attendees.map((a) => a.name),
            companies: [company]
          },
          enrichment.filingRules
        )
      : null
  const filingTarget = filed?.targetFolder ? clip(filed.targetFolder, 120) : null
  const recentMemos = matchRelevantMemos(
    enrichment?.memos,
    company,
    attendees.map((a) => a.name),
    ev.subject || ''
  )
  const hasHistory =
    deals.length > 0 ||
    lastMeeting !== null ||
    win !== null ||
    recentMemos.length > 0 ||
    companySnapshot !== null ||
    ctx.kind === 'ready'
  // History that could not be read is not "no history".
  const unread = ctx.kind === 'unavailable' || company === UNKNOWN_COMPANY
  const fallbackLine = hasHistory || unread ? null : clip(`First tracked meeting with ${company}`, 180)

  const fallbackDate = new Date(safeNowMs + 10 * 60_000)
  const fallbackIso = Number.isFinite(fallbackDate.getTime()) ? fallbackDate.toISOString() : new Date().toISOString()

  return ExternalPreBriefPayloadSchema.parse({
    meetingKey: clip(`${ev.subject}@${ev.start}`, 300) || '@',
    subject: clip(shownSubject, 240),
    startIso: clip(ev.start.trim() || fallbackIso, 64),
    minutesUntil,
    company,
    externalDomains: externalInfo.externalDomains
      .slice(0, 20)
      .map((d) => clip(d, 120))
      .filter(Boolean),
    attendees,
    deals,
    lastMeeting,
    win,
    fallbackLine,
    suggestedTemplate,
    filingTarget,
    recentMemos,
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

/** The OS notice. Held back by quiet mode, it is dropped once the meeting it counts down to has started. */
export function externalPreBriefNotice(payload: ExternalPreBriefPayload): {
  title: string
  body: string
  heldForMs: number
} {
  return {
    title: `${payload.company === UNKNOWN_COMPANY ? payload.subject : payload.company} in ${payload.minutesUntil} min`,
    body: externalPreBriefNotificationText(payload),
    heldForMs: payload.minutesUntil * 60_000
  }
}
