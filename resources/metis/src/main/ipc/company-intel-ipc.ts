import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { coachMayRun, meetingKeyOf, type ConsentState } from '@shared/live-coach/consent'
import {
  COMPANY_INTEL_IPC,
  IntelCuesRequestSchema,
  IntelTestRequestSchema,
  type IntelBrief,
  type IntelSourceStatus,
  type IntelTestReply
} from '@shared/live-coach/company-intel'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface CompanyIntelIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  coachingAllowed(): boolean
  /** Org-level coaching policy check for Settings manual test (does not require liveCoach toggle to be on yet). */
  testAllowed?(): boolean
  consent: { get(meetingKey: string): Promise<ConsentState> }
  intel: {
    sources(): IntelSourceStatus[]
    test(name: string): Promise<IntelTestReply>
    /** The answer from the cache only. */
    cues(request: { meetingStartedAt: number; mentions: readonly string[] }): IntelBrief | null
    /** What the pre-call fetch holds for the next meeting, from the cache only. */
    held(): IntelBrief | null
  }
}

const OFF: IntelTestReply = { kind: 'off', brief: null }

/**
 * The page's seam to company intel. Same order as every coach call: owner sender, sign-in, the organisation's coaching
 * switch, a strict payload, then (in a call) the person's recorded yes for that meeting. The page sends a company name
 * or nothing: never a transcript line. The in-call answer is read from the cache, so it never waits on a network call.
 */
export function registerCompanyIntelIpc(deps: CompanyIntelIpcDeps): void {
  const owner = (event: IpcMainInvokeEvent, surface: string): void => {
    deps.authorizeSender(event as unknown as SenderEventLike, { surface, requireOwner: true, allowedFrames: 'main-window-top' })
  }
  deps.ipcMain.handle(COMPANY_INTEL_IPC.sources, async (event: IpcMainInvokeEvent) => {
    owner(event, 'company-intel.sources')
    return { sources: deps.requireAuth() ? deps.intel.sources() : [] }
  })
  deps.ipcMain.handle(COMPANY_INTEL_IPC.test, async (event: IpcMainInvokeEvent, raw: unknown) => {
    owner(event, 'company-intel.test')
    const parsed = IntelTestRequestSchema.safeParse(raw)
    const allowed = deps.testAllowed ? deps.testAllowed() : deps.coachingAllowed()
    if (!deps.requireAuth() || !allowed || !parsed.success) return OFF
    return deps.intel.test(parsed.data.company).catch((): IntelTestReply => ({ kind: 'empty', brief: null }))
  })
  deps.ipcMain.handle(COMPANY_INTEL_IPC.brief, async (event: IpcMainInvokeEvent) => {
    owner(event, 'company-intel.brief')
    if (!deps.requireAuth() || !deps.coachingAllowed()) return { brief: null }
    try {
      return { brief: deps.intel.held() }
    } catch {
      return { brief: null }
    }
  })
  deps.ipcMain.handle(COMPANY_INTEL_IPC.cues, async (event: IpcMainInvokeEvent, raw: unknown) => {
    owner(event, 'company-intel.cues')
    const none = { brief: null }
    if (!deps.requireAuth() || !deps.coachingAllowed()) return none
    const parsed = IntelCuesRequestSchema.safeParse(raw)
    if (!parsed.success) return none
    if (!coachMayRun(await deps.consent.get(meetingKeyOf(parsed.data.meetingStartedAt)))) return none
    try {
      return { brief: deps.intel.cues({ meetingStartedAt: parsed.data.meetingStartedAt, mentions: parsed.data.mentions }) }
    } catch {
      return none
    }
  })
}
