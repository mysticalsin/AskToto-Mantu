import type { AccountEntity, DealEntity, PersonEntity } from '@shared/brain'
import { coachMeetingFileOk, type CoachMeetingContext } from '@shared/live-coach/meeting-context'
import { authStatus } from '../../auth'
import { deriveOwnDomains } from '../../brain/own-domains'
import { readAliasMap } from '../../brain/corrections'
import { readConfidentialMeetings } from '../../brain/publish'
import { loadAccount, loadDeal, loadEntitySlugs, loadPerson, writeAccount } from '../../brain/store'
import { calendarUpcomingForCoach, type CalendarEventWithSensitivity } from '../../calendar'
import { getPublishedSettingsObservation } from '../../settings-observation'
import type { Settings } from '@shared/ipc'
import { EARLY_JOIN_MS } from './counterpart'
import {
  createCoachContextReader,
  companyGuess,
  newsMatchesCompany,
  resolveCoachAccount,
  type CoachContextLibrary,
  type CoachContextNews,
  type CoachContextQuery
} from './meeting-context'

const MAX_ACCOUNTS = 200
const MAX_PEOPLE = 8
const MAX_DEALS = 6

export interface CoachContextService {
  get(): Promise<CoachMeetingContext>
  /** Copies the account on screen. A later get may clear that screen without clearing the copy. */
  pin(): void
  /**
   * Attaches the saved meeting file. A string title must match the account on screen.
   * A null title uses the pinned account, or the one on screen when nothing was pinned.
   */
  link(request: { file: string; title: string | null }): Promise<boolean>
}

const readableSettings = (): Settings | null => {
  const published = getPublishedSettingsObservation()
  return published?.readable === true ? published.settings : null
}

const aliasMap = (settings: Settings): Map<string, string> => {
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

/**
 * The meeting the coach is in, or the next one when none has started. A private or confidential event is skipped.
 * The harness calendar, when the caller has one, is the only calendar read.
 */
async function pickMeeting(
  harness: CalendarEventWithSensitivity[] | null
): Promise<{ title: string; orgs: string[]; domains: string[] } | null> {
  const now = Date.now()
  const events = harness ?? (await calendarUpcomingForCoach(now).catch(() => null))
  if (!events) return null
  const open = events
    .filter(
      (event) =>
        !event.allDay &&
        event.endMs > now &&
        event.sensitivity !== 'private' &&
        event.sensitivity !== 'confidential'
    )
    .sort((a, b) => a.startMs - b.startMs)
  const started = open.filter((event) => event.startMs <= now + EARLY_JOIN_MS)
  const pick = [...started].sort((a, b) => b.startMs - a.startMs)[0] ?? open[0]
  if (!pick) return null
  return { title: pick.subject, orgs: pick.attendeeOrgs, domains: pick.attendeeDomains ?? [] }
}

async function peopleOf(settings: Settings, account: AccountEntity): Promise<PersonEntity[]> {
  const loaded = await Promise.all(account.people.slice(0, MAX_PEOPLE).map((slug) => loadPerson(settings, slug)))
  return loaded.filter((person): person is PersonEntity => person !== null)
}

async function dealsOf(settings: Settings, account: AccountEntity): Promise<DealEntity[]> {
  const loaded = await Promise.all(account.deals.slice(0, MAX_DEALS).map((slug) => loadDeal(settings, slug)))
  return loaded.filter((deal): deal is DealEntity => deal !== null)
}

/**
 * Cached brain read for the live coach. News comes only from headlines company intel already holds.
 * This function does not fetch. Linking writes the meeting file name onto the matched account and nothing else.
 */
export function createProductionCoachContext(host: {
  harnessCalendar(): CalendarEventWithSensitivity[] | null
  /** Headlines company intel already holds. Null when nothing is cached. No fetch. */
  heldNews(): { company: string; items: readonly CoachContextNews[] } | null
}): CoachContextService {
  const scopedNews = (company: string | null): readonly CoachContextNews[] | null => {
    const held = host.heldNews()
    if (!held || !company || !newsMatchesCompany(held.company, company)) return null
    return held.items
  }
  type Shown = { accountId: string; company: string; title: string; key: string }
  let shown: Shown | null = null
  let pinned: Shown | null = null
  const meetingKey = (meeting: { title: string; orgs: string[]; domains: string[] } | null): string => {
    if (!meeting) return ''
    return [meeting.title, meeting.orgs.join(','), meeting.domains.join(',')].join('\n')
  }
  const reader = createCoachContextReader({
    now: Date.now,
    async session() {
      const meeting = await pickMeeting(host.harnessCalendar())
      return { key: meetingKey(meeting), load: () => loadFor(meeting) }
    },
    onValue(value, key, queryTitle) {
      if (value.kind !== 'ready') {
        if (shown && shown.key !== key) shown = null
        return
      }
      shown = {
        accountId: value.accountId,
        company: value.company,
        title: queryTitle,
        key
      }
    }
  })
  async function loadFor(meeting: { title: string; orgs: string[]; domains: string[] } | null): Promise<{
    library: CoachContextLibrary
    query: CoachContextQuery
    news: readonly CoachContextNews[] | null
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
      if (!settings || !meeting) {
        const query = meeting
          ? {
              ...empty,
              title: meeting.title,
              orgs: meeting.orgs,
              domains: meeting.domains,
              ownDomains: deriveOwnDomains(authStatus())
            }
          : empty
        return { library: blank, query, news: scopedNews(meeting ? companyGuess(query) : null) }
      }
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
      const hidden = await readConfidentialMeetings(settings).catch(() => new Set<string>())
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
        aliasToAccount: aliasMap(settings)
      }
      const matched = resolveCoachAccount(library.accounts, query, library.aliasToAccount)
      const account = matched ? loaded.find((item) => item.id === matched.id) : undefined
      if (account) {
        const [people, deals] = await Promise.all([peopleOf(settings, account), dealsOf(settings, account)])
        library.peopleByAccount = {
          [account.id]: people.map((person) => ({ name: person.name, role: person.role }))
        }
        library.dealsByAccount = {
          [account.id]: deals.map((deal) => ({ name: deal.name, stage: deal.stage, outcome: deal.outcome }))
        }
        library.meetingsByAccount = { [account.id]: account.meetings }
        library.followUpsByAccount = {
          [account.id]: [
            ...people.flatMap((person) => person.commitments),
            ...deals.flatMap((deal) => deal.commitments)
          ]
            .filter((item) => item.status === 'open' && item.text.trim())
            .map((item) => ({ meetingFile: item.meeting, text: item.text }))
        }
      }
      const label = matched?.name ?? companyGuess(query)
      return { library, query, news: scopedNews(label) }
  }
  async function commit(snap: Shown, file: string): Promise<boolean> {
    const settings = readableSettings()
    if (!settings) return false
    const account = await loadAccount(settings, snap.accountId)
    if (!account) return false
    if (account.meetings.some((meeting) => meeting.file === file)) return true
    const date = new Date().toISOString().slice(0, 10)
    await writeAccount(settings, account.id, {
      ...account,
      meetings: [...account.meetings, { file, date, title: snap.title }]
    })
    return true
  }
  return {
    get: () => reader.get(),
    pin() {
      pinned = shown ? { ...shown } : null
    },
    async link(request) {
      const file = request?.file
      if (typeof file !== 'string' || !coachMeetingFileOk(file)) return false
      if (request?.title === null) {
        const snap = pinned ?? shown
        if (!snap) return false
        return commit(snap, file)
      }
      const asked = typeof request?.title === 'string' ? request.title.trim().toLowerCase() : ''
      if (!asked || !shown || asked !== shown.title.trim().toLowerCase()) return false
      return commit(shown, file)
    }
  }
}
