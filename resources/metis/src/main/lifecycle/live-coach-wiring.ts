import type { App, IpcMain } from 'electron'
import type { BriefService } from '../features/live-coach/brief-service'
import { createCoachAnalyzeFn, type CoachCallDeps } from '../features/live-coach/coach-call'
import { createCoachConsent, type CoachConsent } from '../features/live-coach/consent-store'
import type { QaHarness } from '../features/live-coach/qa-harness'
import { loadQaHarness } from '../features/live-coach/qa-harness-loader'
import {
  consentForRecording,
  isRecordingMeetingKey,
  recordingStartedAt
} from '../features/live-coach/recording-session'
import { registerLiveCoachIpc } from '../ipc/live-coach-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { decryptSecret, encryptSecret } from '../secrets'
import type { OwnerSessionAuthority } from './owner-session-authority'

export interface LiveCoachWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  /** Resolved on every check: the provider seam reads live settings and keys. */
  providerDeps(): CoachCallDeps
  /** The organisation's coaching switch (the same source as `coaching` in the governance status). */
  coachingAllowed(): boolean
  /** True only when the policy is readable and turns coaching off; the renderer hides the coach then. */
  coachingOff(): boolean
  /** What the consent store and the QA harness decision are built from, so the caller passes one dependency. */
  host: {
    app: Pick<App, 'getPath' | 'isPackaged'>
    ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey'>
  }
  /** Test seams: a stand-in consent store, and the environment the harness flag is read from. */
  consent?: CoachConsent
  env?: { METIS_COACH_HARNESS?: string }
  /** Test seam: a stand-in brief. Without it the production brief and its T-10 timer are built on first need. */
  brief?: BriefService
}

/**
 * Registers the live coach model check and its consent behind the shared sender authorizer. Hangs off
 * `createOwnerSessionWiring`, so index.ts gains no lines. The provider seam is the one live translation uses. Nothing
 * live runs without a recorded yes, and the QA harness exists only in an unpackaged build started with its flag.
 */
export function bootstrapLiveCoach(deps: LiveCoachWiringDeps): void {
  const { ipcMain, authorizeSender, requireAuth, host } = deps
  // The page names the meeting key, so a decision counts only inside the recording main owns. The QA harness has no
  // recording of its own: once it is loaded its meeting may be asked, and only then.
  let harnessLoaded = false
  const consent = consentForRecording(
    deps.consent ??
      createCoachConsent(host.app.getPath('userData'), host.ownerSession, { seal: encryptSecret, open: decryptSecret }),
    () => (harnessLoaded ? 0 : recordingStartedAt()),
    (meetingKey) => harnessLoaded || isRecordingMeetingKey(meetingKey)
  )
  let harness: QaHarness | null = null
  // The brain, calendar and timer modules load on first need; the timer then runs until the app quits.
  let production: Promise<BriefService> | null = null
  const productionBrief = (): Promise<BriefService> =>
    (production ??= import('./live-coach-brief-wiring').then(
      (m) =>
        m.createProductionBrief({
          app: host.app,
          ownerSession: host.ownerSession,
          requireAuth,
          coachingAllowed: deps.coachingAllowed,
          harnessCalendar: () => harness?.calendar() ?? null
        }).service
    ))
  const brief: BriefService = deps.brief ?? {
    get: async (k) => (await productionBrief()).get(k),
    refresh: async (k) => (await productionBrief()).refresh(k)
  }
  registerLiveCoachIpc({
    ipcMain,
    authorizeSender,
    requireAuth,
    analyze: (request, signal) => createCoachAnalyzeFn(deps.providerDeps())(request, signal),
    coachingAllowed: deps.coachingAllowed,
    coachingOff: deps.coachingOff,
    consent,
    brief
  })
  // The timer has to run before anyone asks, so the production brief is built now.
  if (!deps.brief) void productionBrief().catch(() => undefined)
  const flag = (deps.env ?? process.env).METIS_COACH_HARNESS
  void loadQaHarness({ isPackaged: host.app.isPackaged, flag })
    .then((qa) => {
      if (!qa) return
      harnessLoaded = true
      harness = qa
      qa.register({
        ipcMain,
        authorizeSender,
        requireAuth,
        seedBrain: async (fixture) => (await import('./live-coach-brief-wiring')).seedBrainIntoProfile(fixture)
      })
    })
    .catch(() => undefined)
}
