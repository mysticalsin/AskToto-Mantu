import { loadMembers } from '../../brain/account-members'
import { shownClaim } from '../../brain/shown-claim'
import type { AccountEntity, DealEntity, PersonEntity } from '@shared/brain'
import { localDay } from '@shared/brain-decision-labels'
import { coachMeetingFileOk, type CoachMeetingContext } from '@shared/live-coach/meeting-context'
import { authSessionGeneration, authStatus } from '../../auth'
import { queryAgendaMemory, seeAgendaMemory } from '../../brain/agenda-memory'
import { deriveOwnDomains } from '../../brain/own-domains'
import { loadAliasMap } from '../../brain/alias-map-load'
import type { AliasMap } from '../../brain/corrections'
import { readConfidentialMeetingsMemo } from '../../brain/confidential-memo'
import { loadAccount, loadDeal, loadEntitySlugs, loadPerson, writeAccount } from '../../brain/store'
import { calendarUpcomingForCoach, type CalendarEventWithSensitivity } from '../../calendar'
import { getPublishedSettingsObservation } from '../../settings-observation'
import type { Settings } from '@shared/ipc'
import {
  createCoachContextReader,
  companyGuess,
  newsMatchesCompany,
  resolveCoachAccount,
  type CoachContextLibrary,
  type CoachContextNews,
  type CoachContextQuery
} from './meeting-context'
import { endedInvites, INVITE_SEARCH, isOwnPerson } from './past-invites'

const MAX_ACCOUNTS = 200
const MAX_PEOPLE = 8
const MAX_DEALS = 6
const MAX_QUEUED = 4
const QUEUE_MS = 10 * 60_000

export interface CoachContextService {
  get(): Promise<CoachMeetingContext>
  /** Copies the identity of the meeting under way. A later get may move on without clearing the copy. */
  pin(): void
  /**
   * Attaches the saved meeting file to the meeting under way (calendar identity, not what is on screen).
   * A string title must match that meeting or the pinned one.
   * A null title uses the pinned meeting, or the one under way.
   * When that meeting's account is not resolved yet the link is queued and applied when its read resolves,
   * in the same session generation. Sign-out and an auth change drop it.
   */
  link(request: { file: string; title: string | null }): Promise<boolean>
  /** Drops the cache, the meeting identity, the pin and the queue. */
  reset(): void
}

const readableSettings = (): Settings | null => {
  const published = getPublishedSettingsObservation()
  return published?.readable === true ? published.settings : null
}

const accountAliases = (names: AliasMap): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [key, entry] of names) {
    if (entry.kind === 'account' && entry.id) out.set(key, entry.id)
  }
  return out
}

/**
 * The meeting under way, or the next one when none has started.
 * A meeting that has not started does not displace the current one.
 * A private or confidential event is skipped.
 * The harness calendar, when the caller has one, is the only calendar read.
 */
async function pickMeeting(
  harness: CalendarEventWithSensitivity[] | null
): Promise<{ title: string; orgs: string[]; domains: string[]; underway: boolean } | null> {
  const now = Date.now()
  const events = harness ?? (await calendarUpcomingForCoach(now).catch(() => null))
  if (!events) return null
  const open = events
    .filter(
      (event) =>
        !event.allDay && event.endMs > now && event.sensitivity !== 'private' && event.sensitivity !== 'confidential'
    )
    .sort((a, b) => a.startMs - b.startMs)
  const underway = open.filter((event) => event.startMs <= now)
  const pick = underway.length > 0 ? underway[underway.length - 1] : open[0]
  if (!pick) return null
  return {
    title: pick.subject,
    orgs: pick.attendeeOrgs,
    domains: pick.attendeeDomains ?? [],
    underway: pick.startMs <= now
  }
}

function peopleOf(settings: Settings, account: AccountEntity, names: AliasMap): Promise<PersonEntity[]> {
  return loadMembers(account.people.slice(0, MAX_PEOPLE), 'person', names, (slug) => loadPerson(settings, slug))
}

function dealsOf(settings: Settings, account: AccountEntity, names: AliasMap): Promise<DealEntity[]> {
  return loadMembers(account.deals.slice(0, MAX_DEALS), 'deal', names, (slug) => loadDeal(settings, slug))
}

/**
 * Cached brain read for the live coach. News comes only from headlines company intel already holds.
 * The cache, the account on screen, and the pin belong to one auth session generation.
 * This function does not fetch. Linking writes the meeting file name onto the matched account and nothing else.
 */
export function createProductionCoachContext(host: {
  harnessCalendar(): CalendarEventWithSensitivity[] | null
  /** Headlines company intel already holds. Null when nothing is cached. No fetch. */
  heldNews(): { company: string; items: readonly CoachContextNews[] } | null
  /** Defaults to the shared coach budget. Tests pass a shorter wait. */
  budgetMs?: number
  /** Defaults to the signed-in session. A different number never replays the previous account. */
  generation?: () => number
}): CoachContextService {
  const scopedNews = (company: string | null): readonly CoachContextNews[] | null => {
    const held = host.heldNews()
    if (!held || !company || !newsMatchesCompany(held.company, company)) return null
    return held.items
  }
  type Identity = { key: string; title: string; generation: number }
  type Outcome = { generation: number; accountId: string | null; title: string }
  type Queued = Identity & { file: string; at: number }
  let current: Identity | null = null
  let pinned: Identity | null = null
  let pending: Queued[] = []
  let sessionSeq = 0
  const outcomes = new Map<string, Outcome>()
  const generationOf = (): number => (host.generation ?? authSessionGeneration)()
  const meetingKey = (meeting: { title: string; orgs: string[]; domains: string[] } | null): string => {
    if (!meeting) return ''
    return [meeting.title, meeting.orgs.join(','), meeting.domains.join(',')].join('\n')
  }
  const reader = createCoachContextReader({
    now: Date.now,
    budgetMs: host.budgetMs,
    generation: generationOf,
    async session() {
      const asked = ++sessionSeq
      const meeting = await pickMeeting(host.harnessCalendar())
      const key = meetingKey(meeting)
      if (asked === sessionSeq) {
        current = meeting?.underway ? { key, title: meeting.title, generation: generationOf() } : null
      }
      return { key, load: () => loadFor(meeting), label: meeting?.title }
    },
    onSettled(value, key, queryTitle) {
      const generation = generationOf()
      if (value.kind === 'unavailable' || value.kind === 'loading') return
      outcomes.set(key, {
        generation,
        accountId: value.kind === 'ready' ? value.accountId : null,
        title: queryTitle
      })
      const now = Date.now()
      const mine = pending.filter((item) => item.key === key && item.generation === generation)
      pending = pending.filter((item) => !mine.includes(item) && now - item.at <= QUEUE_MS)
      if (value.kind !== 'ready') return
      for (const item of mine) {
        void commit({ accountId: value.accountId, title: item.title, generation }, item.file).catch(() => false)
      }
    }
  })
  async function loadFor(meeting: { title: string; orgs: string[]; domains: string[] } | null): Promise<{
    library: CoachContextLibrary
    query: CoachContextQuery
    news: readonly CoachContextNews[] | null
    unreadable?: boolean
  }> {
    const settings = readableSettings()
    const empty: CoachContextQuery = { title: '', orgs: [], domains: [], ownDomains: [] }
    const blank = {
      accounts: [],
      peopleByAccount: {},
      dealsByAccount: {},
      meetingsByAccount: {},
      followUpsByAccount: {},
      wins: []
    }
    if (!settings) {
      return { library: blank, query: empty, news: null, unreadable: true }
    }
    if (!meeting) return { library: blank, query: empty, news: null }
    const slugs = (await loadEntitySlugs(settings, 'account')).slice(0, MAX_ACCOUNTS)
    const loaded = (await Promise.all(slugs.map((slug) => loadAccount(settings, slug)))).filter(
      (account): account is AccountEntity => account !== null
    )
    const query: CoachContextQuery = {
      title: meeting.title,
      orgs: meeting.orgs,
      domains: meeting.domains,
      ownDomains: deriveOwnDomains({ email: authStatus().email ?? undefined, domain: authStatus().domain })
    }
    // Not knowing which meetings are confidential must not pass for none being so.
    const hidden = await readConfidentialMeetingsMemo(settings).catch(() => null)
    if (!hidden) return { library: blank, query: empty, news: null, unreadable: true }
    // The match decides which account a meeting file is linked to, so no answer is "unreadable", not "no aliases".
    const names = await loadAliasMap(settings).catch(() => null)
    if (!names) return { library: blank, query: empty, news: null, unreadable: true }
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
      hiddenFiles: hidden,
      aliasToAccount: accountAliases(names)
    }
    const matched = resolveCoachAccount(library.accounts, query, library.aliasToAccount)
    const account = matched ? loaded.find((item) => item.id === matched.id) : undefined
    if (account) {
      const [people, deals] = await Promise.all([peopleOf(settings, account, names), dealsOf(settings, account, names)])
      // Who else from their organisation was invited before, even before deep entity extraction runs.
      const me = {
        email: authStatus().email,
        names: [settings.profile?.name, authStatus().name],
        company: account.name
      }
      const combinedPeople: Array<{ name: string; role: string | null }> = people
        .filter((person) => !isOwnPerson(person, me))
        .map((person) => ({ name: person.name, role: shownClaim(person.role, person.role_provenance, 80) }))
      try {
        const ownDomainsLower = query.ownDomains.map((d) => d.toLowerCase())
        const seenNames = new Set(combinedPeople.map((p) => p.name.toLowerCase().trim()))
        const agendaQuery = [account.name, ...query.orgs, ...query.domains].filter(Boolean).join(' ')
        const ownEmail = me.email?.toLowerCase()
        await seeAgendaMemory(settings)
        const agendaHits = queryAgendaMemory(settings, agendaQuery, {
          confidential: hidden,
          maxResults: INVITE_SEARCH,
          ownEmails: ownEmail ? new Set([ownEmail]) : undefined
        })
        for (const record of endedInvites(
          agendaHits.map((hit) => hit.record),
          Date.now()
        )) {
          for (const att of record.attendees) {
            const dom = att.email?.toLowerCase().split('@')[1] ?? ''
            if (dom && ownDomainsLower.some((od) => dom === od || dom.endsWith(`.${od}`))) continue
            const display = (att.name || att.email || '').trim()
            if (!display || isOwnPerson({ name: display, email: att.email }, me)) continue
            const normKey = display.toLowerCase()
            if (seenNames.has(normKey)) continue
            seenNames.add(normKey)
            combinedPeople.push({ name: display, role: `invited ${record.date}` })
          }
        }
      } catch {
        // Agenda memory is best-effort enrichment; Brain entities still stand on their own.
      }
      library.peopleByAccount = { [account.id]: combinedPeople }
      library.dealsByAccount = {
        [account.id]: deals.map((deal) => ({ name: deal.name, stage: deal.stage, outcome: deal.outcome }))
      }
      library.meetingsByAccount = { [account.id]: account.meetings }
      library.followUpsByAccount = {
        [account.id]: [...people.flatMap((person) => person.commitments), ...deals.flatMap((deal) => deal.commitments)]
          .filter((item) => item.status === 'open' && item.text.trim())
          .map((item) => ({ meetingFile: item.meeting, text: item.text }))
      }
    }
    const label = matched?.name ?? companyGuess(query)
    return { library, query, news: scopedNews(label) }
  }
  type Snap = { accountId: string; title: string; generation: number }
  async function commit(snap: Snap, file: string): Promise<boolean> {
    if (snap.generation !== generationOf()) return false
    const settings = readableSettings()
    if (!settings) return false
    const account = await loadAccount(settings, snap.accountId)
    if (snap.generation !== generationOf()) return false
    if (!account) return false
    if (account.meetings.some((meeting) => meeting.file === file)) return true
    const date = localDay(new Date())
    await writeAccount(settings, account.id, {
      ...account,
      meetings: [...account.meetings, { file, date, title: snap.title }]
    })
    return true
  }
  return {
    get: () => reader.get(),
    pin() {
      const generation = generationOf()
      pinned = current && current.generation === generation ? { ...current } : null
    },
    async link(request) {
      const file = request?.file
      if (typeof file !== 'string' || !coachMeetingFileOk(file)) return false
      const generation = generationOf()
      if (pinned && pinned.generation !== generation) pinned = null
      if (current && current.generation !== generation) current = null
      let target: Identity | null
      if (request?.title === null) {
        target = pinned ?? current
      } else {
        const asked = typeof request?.title === 'string' ? request.title.trim().toLowerCase() : ''
        const same = (item: Identity | null): boolean => item !== null && item.title.trim().toLowerCase() === asked
        target = asked ? ([pinned, current].find(same) ?? null) : null
      }
      if (!target) return false
      const out = outcomes.get(target.key)
      if (out && out.generation === generation) {
        if (out.accountId === null) return false
        return commit({ accountId: out.accountId, title: target.title, generation }, file)
      }
      const now = Date.now()
      pending = pending.filter((item) => now - item.at <= QUEUE_MS && item.generation === generation)
      if (!pending.some((item) => item.key === target.key && item.file === file)) {
        pending.push({ ...target, file, at: now })
        pending = pending.slice(-MAX_QUEUED)
      }
      return true
    },
    reset() {
      current = null
      pinned = null
      pending = []
      outcomes.clear()
      reader.reset()
    }
  }
}
