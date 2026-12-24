import { memberSlug } from '../brain/account-members'
import { loadAliasMap } from '../brain/alias-map-load'
import type { AliasMap } from '../brain/corrections'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { BrowserWindow, type App } from 'electron'
import { BRIEF_DUE_EVENT } from '@shared/live-coach/brief'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import { loadPeopleBatch } from '../brain/people-batch'
import { deriveOwnDomains } from '../brain/own-domains'
import { brainRecallStatus } from '../brain/recall-status'
import { readConfidentialMeetingsMemo } from '../brain/confidential-memo'
import { queryAgendaMemory, seeAgendaMemory } from '../brain/agenda-memory'
import {
  loadAccountsBatch,
  loadDeal,
  loadEntitySlugs,
  loadPerson,
  readIndexAsync,
  writeAccount,
  writeDeal,
  writeIndex,
  writePerson
} from '../brain/store'
import { authStatus } from '../auth'
import { calendarUpcomingForCoach, orgOfAddress, type CalendarEventWithSensitivity } from '../calendar'
import { createBrainBriefPort } from '../features/live-coach/brief-brain-port'
import { createBriefCache } from '../features/live-coach/brief-cache-store'
import { createBriefService, type BriefService } from '../features/live-coach/brief-service'
import { INVITE_SEARCH } from '../features/live-coach/past-invites'
import { createCounterpartSource, type Counterpart, type CounterpartSource } from '../features/live-coach/counterpart'
import { seedBrainFixture } from '../features/live-coach/qa-brain-seed'
import { recordingStartedAt } from '../features/live-coach/recording-session'
import { startCoachBriefSchedule } from '../infra/scheduler/coach-brief-schedule'
import { decryptSecret, encryptSecret } from '../secrets'
import type { Settings } from '@shared/ipc'
import { getPublishedSettingsObservation } from '../settings-observation'
import { resolveMeetingsFolder, writeSaved } from '../transcripts'
import { ownerPartitionScope } from './owner-partition-scope'
import type { OwnerSessionAuthority } from './owner-session-authority'
import { chromiumProfilePath, withoutVerbatimPrefix } from './profile-path'

export interface ProductionBriefHost {
  app: Pick<App, 'getPath'>
  ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey'>
  /** Defaults to G19's partition in force; a test seam. */
  partition?(): string | null
  requireAuth(): boolean
  coachingAllowed(): boolean
  /** The QA harness's stand-in calendar, when it is loaded and seeded. */
  harnessCalendar(): CalendarEventWithSensitivity[] | null
  /** The QA harness has a call going; main records none for it, so it is asked here. */
  harnessCallLive(): boolean
  /** Called once, up to 30 minutes ahead, to pre-warm company intel and coach context before the call. */
  onMeetingPrewarm?(meeting: Counterpart): void | Promise<void>
  /** Called once, at T-10, with the meeting that is about to start. Never for a private or confidential event. */
  onMeetingDue?(meeting: Counterpart): void | Promise<void>
}

/** The settings of the profile in force, only while they are readable. */
const readableSettings = () => {
  const published = getPublishedSettingsObservation()
  return published?.readable === true ? published.settings : null
}

const MAX_ACCOUNTS_READ = 500
const MAX_PEOPLE_SEARCHED = 2_000

const aliasesOrNone = (s: Settings): Promise<AliasMap> => loadAliasMap(s).catch((): AliasMap => new Map())

/**
 * The brief's production parts: the brain read, the calendar, the sealed cache and the T-10 timer. The caller builds it
 * once.
 */
export function createProductionBrief(host: ProductionBriefHost): { service: BriefService; stop(): void } {
  const brain = createBrainBriefPort({
    settings: readableSettings,
    recallStatus: brainRecallStatus,
    confidential: readConfidentialMeetingsMemo,
    async accounts(settings) {
      const slugs = (await loadEntitySlugs(settings, 'account')).slice(0, MAX_ACCOUNTS_READ)
      const accounts = await loadAccountsBatch(settings, slugs)
      await seeAgendaMemory(settings) // last: agendaHistory below is synchronous and is asked right after this
      return accounts
    },
    // Shown only: without the map a renamed name is not found, so less is shown.
    person: async (s, name) => loadPerson(s, memberSlug(await aliasesOrNone(s), 'person', name)),
    async unplaced(settings) {
      const slugs = (await loadEntitySlugs(settings, 'person')).slice(0, MAX_PEOPLE_SEARCHED)
      return (await loadPeopleBatch(settings, slugs)).filter((person) => !person.account)
    },
    deal: async (s, name) => loadDeal(s, memberSlug(await aliasesOrNone(s), 'deal', name)),
    ownOrg: () => orgOfAddress(authStatus().email),
    self: () => ({
      email: authStatus().email ?? undefined,
      names: [readableSettings()?.profile?.name, authStatus().name]
    }),
    ownDomains: () => deriveOwnDomains({ email: authStatus().email ?? undefined, domain: authStatus().domain }),
    async aliasToAccount(settings) {
      const out = new Map<string, string>()
      for (const [key, entry] of await aliasesOrNone(settings)) {
        if (entry.kind === 'account' && entry.id) out.set(key, entry.id)
      }
      return out
    },
    agendaHistory(settings, query) {
      const text = [query.title, ...query.orgs, ...query.domains].filter(Boolean).join(' ')
      const ownEmail = authStatus().email?.toLowerCase()
      return queryAgendaMemory(settings, text, {
        confidential: query.confidential,
        maxResults: INVITE_SEARCH,
        ownEmails: ownEmail ? new Set([ownEmail]) : undefined
      }).map((hit) => hit.record)
    }
  })
  // Once the QA harness has stood in a calendar it is the only one read, so a calendar cached before the seed cannot hide it.
  const calendar = createCounterpartSource({ events: calendarUpcomingForCoach })
  const harness = createCounterpartSource({ events: async () => host.harnessCalendar() })
  const counterpart: CounterpartSource = {
    next: (nowMs, options) => (host.harnessCalendar() ? harness.next(nowMs, options) : calendar.next(nowMs, options)),
    // A harness call stands in for its calendar's one meeting, wherever that sits on the clock.
    underWay: async (nowMs) => {
      if (!host.harnessCalendar()) return calendar.underWay(nowMs)
      const standIn = await harness.next(nowMs, { inProgress: true })
      return standIn ? [standIn] : []
    }
  }
  const callLive = (): boolean => recordingStartedAt() !== null || host.harnessCallLive()
  const service = createBriefService({
    brain,
    counterpart,
    coachingAllowed: host.coachingAllowed,
    callLive,
    store: createBriefCache(
      host.app.getPath('userData'),
      host.ownerSession,
      { seal: encryptSecret, open: decryptSecret },
      host.partition
    ),
    now: Date.now,
    scope: ownerPartitionScope({ ownerSession: host.ownerSession, partition: host.partition })
  })
  const notify = (meetingKey: string): void => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(BRIEF_DUE_EVENT, { meetingKey })
  }
  // A T-10 that fires during an earlier call: the brief is built and saved then, and the page is told once the call has
  // ended, if that meeting has not started. The timer's own minute tick is what notices the end of the call.
  let waiting: string | null = null
  let upcomingNow: Counterpart | null = null
  const stop = startCoachBriefSchedule({
    enabled: () => host.requireAuth() && host.coachingAllowed(),
    runImmediate: true,
    async next(nowMs) {
      const upcoming = await counterpart.next(nowMs)
      upcomingNow = upcoming
      if (waiting !== null && !callLive()) {
        const key = waiting
        waiting = null
        if (upcoming?.meetingKey === key && upcoming.startMs > nowMs) notify(key)
      }
      return upcoming
    },
    now: Date.now,
    async onPrewarm(meetingKey) {
      // Pre-warm company intel, coach context, and the sealed pre-call brief up to 30 minutes before the call
      // so the coach never needs to search during the meeting.
      if (upcomingNow && upcomingNow.meetingKey === meetingKey && !upcomingNow.restricted) {
        try {
          await host.onMeetingPrewarm?.(upcomingNow)
        } catch {
          // Company intel is optional: the brief never depends on it.
        }
      }
      await service.refresh(meetingKey, { cacheOnly: true })
    },
    async onDue(meetingKey) {
      // Build it now so the card opens at once; the payload carries only the key, never a fact.
      if (upcomingNow && upcomingNow.meetingKey === meetingKey && !upcomingNow.restricted) {
        try {
          await host.onMeetingDue?.(upcomingNow)
        } catch {
          // Company intel is optional: the brief never depends on it.
        }
      }
      await service.refresh(meetingKey, { cacheOnly: true })
      if (callLive()) waiting = meetingKey
      else notify(meetingKey)
    }
  })
  return { service, stop }
}

/** The real path of a folder that may not exist yet: its nearest existing parent is resolved and the rest appended. */
async function realPathOf(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    return await realpath(absolute)
  } catch {
    const parent = dirname(absolute)
    return parent === absolute ? absolute : join(await realPathOf(parent), basename(absolute))
  }
}

/** True when `folder` is the profile folder or inside it once every link on both paths is followed. */
async function insideProfile(profile: string, folder: string): Promise<boolean> {
  const canonical = async (filePath: string): Promise<string> =>
    withoutVerbatimPrefix(await realPathOf(chromiumProfilePath(filePath)))
  const inside = relative(await canonical(profile), await canonical(folder))
  return !(inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
}

/**
 * Writes a QA fixture into the brain store of the profile the app was launched with. Refused unless a profile folder
 * was given (`ASKTOTO_USERDATA`) and the meetings folder resolves inside it, so it can never reach a real brain.
 */
export async function seedBrainIntoProfile(
  fixture: QaBrainFixture,
  env: { ASKTOTO_USERDATA?: string } = process.env
): Promise<boolean> {
  const profile = env.ASKTOTO_USERDATA?.trim()
  if (!profile) return false
  const settings = readableSettings()
  if (!settings) return false
  // The configured folder is checked before it is resolved: resolving copies legacy meetings forward into it.
  const configured = settings.meetingsFolder?.trim()
  if (configured && !(await insideProfile(profile, configured))) return false
  if (!(await insideProfile(profile, resolveMeetingsFolder(settings)))) return false
  return seedBrainFixture(fixture, {
    writeAccount: (slug, account) => writeAccount(settings, slug, account),
    writePerson: (slug, person) => writePerson(settings, slug, person),
    writeDeal: (slug, deal) => writeDeal(settings, slug, deal),
    writeMeeting: (file, markdown) =>
      writeSaved(join(resolveMeetingsFolder(settings), file), markdown, !!settings.encryptTranscripts),
    readIndex: () => readIndexAsync(settings),
    writeIndex: (index) => writeIndex(settings, index)
  })
}
