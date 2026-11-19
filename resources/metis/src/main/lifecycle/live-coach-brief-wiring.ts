import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { BrowserWindow, type App } from 'electron'
import type { AccountEntity } from '@shared/brain'
import { BRIEF_DUE_EVENT } from '@shared/live-coach/brief'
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
import { createCounterpartSource, type CounterpartSource } from '../features/live-coach/counterpart'
import { seedBrainFixture } from '../features/live-coach/qa-brain-seed'
import { recordingStartedAt } from '../features/live-coach/recording-session'
import { startCoachBriefSchedule } from '../infra/scheduler/coach-brief-schedule'
import { decryptSecret, encryptSecret } from '../secrets'
import { getPublishedSettingsObservation } from '../settings-observation'
import { resolveMeetingsFolder, writeSaved } from '../transcripts'
import type { OwnerSessionAuthority } from './owner-session-authority'

export interface ProductionBriefHost {
  app: Pick<App, 'getPath'>
  ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey'>
  requireAuth(): boolean
  coachingAllowed(): boolean
  /** The QA harness's stand-in calendar, when it is loaded and seeded. */
  harnessCalendar(): CalendarEventWithSensitivity[] | null
  /** The QA harness has a call going; main records none for it, so it is asked here. */
  harnessCallLive(): boolean
}

/** The settings of the profile in force, only while they are readable. */
const readableSettings = () => {
  const published = getPublishedSettingsObservation()
  return published?.readable === true ? published.settings : null
}

const MAX_ACCOUNTS_READ = 500

/**
 * The brief's production parts: the brain read, the calendar, the sealed cache and the T-10 timer. The caller builds it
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
    next: (nowMs, options) => (host.harnessCalendar() ? harness.next(nowMs, options) : calendar.next(nowMs, options))
  }
  const service = createBriefService({
    brain,
    counterpart,
    coachingAllowed: host.coachingAllowed,
    callLive: () => recordingStartedAt() !== null || host.harnessCallLive(),
    store: createBriefCache(host.app.getPath('userData'), host.ownerSession, {
      seal: encryptSecret,
      open: decryptSecret
    }),
    now: Date.now
  })
  const stop = startCoachBriefSchedule({
    enabled: () => host.requireAuth() && host.coachingAllowed(),
    next: (nowMs) => counterpart.next(nowMs),
    now: Date.now,
    async onDue(meetingKey) {
      // Build it now so the card opens at once; the payload carries only the key, never a fact.
      await service.refresh(meetingKey)
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(BRIEF_DUE_EVENT, { meetingKey })
    }
  })
  return { service, stop }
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
  const inside = relative(resolve(profile), resolve(resolveMeetingsFolder(settings)))
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return false
  return seedBrainFixture(fixture, {
    writeAccount: (slug, account) => writeAccount(settings, slug, account),
    writePerson: (slug, person) => writePerson(settings, slug, person),
    writeMeeting: (file, markdown) =>
      writeSaved(join(resolveMeetingsFolder(settings), file), markdown, !!settings.encryptTranscripts),
    readIndex: () => readIndexAsync(settings),
    writeIndex: (index) => writeIndex(settings, index)
  })
}
