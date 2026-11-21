import { IPC } from './ipc'
import { LIVE_COACH_IPC } from './live-coach/analysis'

/**
 * Read channels a window may call. Anything absent is refused for every role, so a write or a
 * privileged channel (settings writes, live-coach analyze, consent, brief, model ready) cannot be
 * widened by registering it here by accident.
 *
 * `onboarding` is the main BrowserWindow while exclusive onboarding is live, not a second window.
 * `window:mode` stays on that same window because the handler reapplies the exclusive stage. It is
 * not granted to the coach pin.
 *
 * Brain names and recovered transcript drafts stay off the onboarding window. Onboarding does not
 * render the ASR name bias or the recovered-draft toast, and neither value is required to finish
 * setup. The coach pin does not render them either. Settings, the right-edge report, org coaching
 * status, and crash reports are the reads those windows actually use.
 */
export type SenderWindow = 'main' | 'onboarding' | 'coach-pin' | 'app' | 'unknown'

export type SenderVerdict = 'allow' | 'refuse'

const READ_ONLY: Record<string, readonly Exclude<SenderWindow, 'unknown'>[]> = {
  [IPC.settingsGet]: ['main', 'onboarding', 'coach-pin'],
  [IPC.recoveredDraftCount]: ['main'],
  [IPC.windowMode]: ['main', 'onboarding'],
  [IPC.rightEdgeState]: ['main', 'onboarding', 'coach-pin'],
  [IPC.brainEntityNames]: ['main'],
  [IPC.rendererCrash]: ['main', 'onboarding', 'coach-pin', 'app'],
  [LIVE_COACH_IPC.orgStatus]: ['main', 'onboarding', 'coach-pin']
}

export function decideChannelSender(window: SenderWindow, channel: string): SenderVerdict {
  if (window === 'unknown') return 'refuse'
  const allowed = READ_ONLY[channel]
  if (!allowed) return 'refuse'
  return allowed.includes(window) ? 'allow' : 'refuse'
}

export function rendererWindowFromSearch(search: string): 'main' | 'onboarding' | 'coach-pin' {
  const params = new URLSearchParams(search)
  if (params.get('surface') === 'coach') return 'coach-pin'
  if (params.get('exclusiveOnboarding') === '1') return 'onboarding'
  return 'main'
}

export function currentRendererSearch(): string {
  const loc = (globalThis as { location?: { search?: string } }).location
  return typeof loc?.search === 'string' ? loc.search : ''
}

export function rendererMayInvoke(channel: string, search = currentRendererSearch()): boolean {
  return decideChannelSender(rendererWindowFromSearch(search), channel) === 'allow'
}
