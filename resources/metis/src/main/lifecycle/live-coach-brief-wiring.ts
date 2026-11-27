import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { BrowserWindow, type App } from 'electron'
import type { AccountEntity } from '@shared/brain'
import { BRIEF_DUE_EVENT, type BriefFact } from '@shared/live-coach/brief'
import { meetingIsExternal, recapWanted } from '@shared/pre-meeting-audience'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import { brainRecallStatus } from '../brain/recall-status'
import { readConfidentialMeetings } from '../brain/publish'
import {
  loadAccount,
  loadDeal,
  loadEntitySlugs,
  loadPerson,
  readIndexAsync,
  writeAccount,
  writeIndex,
  writePerson
} from '../brain/store'
import { authStatus } from '../auth'
import { calendarUpcomingForCoach, orgOfAddress, type CalendarEventWithSensitivity } from '../calendar'
import { createBrainBriefPort } from '../features/live-coach/brief-brain-port'
import { createBriefCache } from '../features/live-coach/brief-cache-store'
import { createBriefService, type BriefService } from '../features/live-coach/brief-service'
import { createCounterpartSource, type Counterpart, type CounterpartSource } from '../features/live-coach/counterpart'
import { seedBrainFixture } from '../features/live-coach/qa-brain-seed'
import { recordingStartedAt } from '../features/live-coach/recording-session'
import { startCoachBriefSchedule } from '../infra/scheduler/coach-brief-schedule'
import { decryptSecret, encryptSecret } from '../secrets'
import { getPublishedSettingsObservation } from '../settings-observation'
import { resolveMeetingsFolder, writeSaved } from '../transcripts'
import { ownerPartitionScope } from './owner-partition-scope'
import type { OwnerSessionAuthority } from './owner-session-authority'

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
  /** Called once, at T-5, with the meeting that is about to start. Never for a private or confidential event. */
  onMeetingDue?(meeting: Counterpart): void
  /** Cited headlines for the meeting. Empty when company intel is off or the company is unknown. */
  news?(meeting: Counterpart): Promise<readonly BriefFact[]>
}

/** The settings of the profile in force, only while they are readable. */
const readableSettings = () => {
  const published = getPublishedSettingsObservation()
  return published?.readable === true ? published.settings : null
}

const MAX_ACCOUNTS_READ = 500

/**
 * The brief's production parts: the brain read, the calendar, the sealed cache and the T-5 timer. The caller builds it
 * once.
 */
export function createProductionBrief(host: ProductionBriefHost): { service: BriefService; stop(): void } {
  const brain = createBrainBriefPort({
    settings: readableSettings,
    recallStatus: brainRecallStatus,
    confidential: readConfidentialMeetings,
    async accounts(settings) {
      const slugs = (await loadEntitySlugs(settings, 'account')).slice(0, MAX_ACCOUNTS_READ)
      const loaded = await Promise.all(slugs.map((slug) => loadAccount(settings, slug)))
      return loaded.filter((a): a is AccountEntity => a !== null)
    },
    person: loadPerson,
    deal: loadDeal,
    ownOrg: () => orgOfAddress(authStatus().email)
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
    recapAllowed: () => {
      const settings = readableSettings()
      if (!settings) return false
      return settings.preMeetingRecapExternal !== false || settings.preMeetingRecapInternal === true
    },
    callLive,
    store: createBriefCache(
      host.app.getPath('userData'),
      host.ownerSession,
      { seal: encryptSecret, open: decryptSecret },
      host.partition
    ),
    now: Date.now,
    scope: ownerPartitionScope({ ownerSession: host.ownerSession, partition: host.partition }),
    ...(host.news ? { news: host.news } : {})
  })
  const notify = (meetingKey: string): void => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(BRIEF_DUE_EVENT, { meetingKey })
  }
  // A T-5 that fires during an earlier call: the brief is built and saved then, and the page is told once the call has
  // ended, if that meeting has not started. The timer's own minute tick is what notices the end of the call.
  let waiting: string | null = null
  let upcomingNow: Counterpart | null = null
  const recapOn = (): boolean => {
    const settings = readableSettings()
    if (!settings) return false
    return settings.preMeetingRecapExternal !== false || settings.preMeetingRecapInternal === true
  }
  const stop = startCoachBriefSchedule({
    enabled: () => host.requireAuth() && (host.coachingAllowed() || recapOn()),
    async next(nowMs) {
      const upcoming = await counterpart.next(nowMs)
      upcomingNow = upcoming
      if (waiting !== null && !callLive()) {
        const key = waiting
        waiting = null
        if (upcoming?.meetingKey === key && upcoming.startMs > nowMs) notify(key)
      }
      if (!upcoming) return null
      const domain = readableSettings()?.azureAllowedDomain ?? ''
      return {
        meetingKey: upcoming.meetingKey,
        startMs: upcoming.startMs,
        external: meetingIsExternal(upcoming.domains, domain)
      }
    },
    remind: (meeting) => {
      const settings = readableSettings()
      if (!settings) return false
      return recapWanted(meeting.external !== false, settings)
    },
    now: Date.now,
    async onDue(meetingKey) {
      // Build it now so the card opens at once; the payload carries only the key, never a fact.
      if (upcomingNow && upcomingNow.meetingKey === meetingKey && !upcomingNow.restricted) {
        try {
          host.onMeetingDue?.(upcomingNow)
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
  const inside = relative(await realPathOf(profile), await realPathOf(folder))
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
    writeMeeting: (file, markdown) =>
      writeSaved(join(resolveMeetingsFolder(settings), file), markdown, !!settings.encryptTranscripts),
    readIndex: () => readIndexAsync(settings),
    writeIndex: (index) => writeIndex(settings, index)
  })
}
