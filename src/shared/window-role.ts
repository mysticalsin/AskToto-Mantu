import { CONVERSATION_IPC } from './conversation/conversation-session'
import { IPC } from './ipc'

/**
 * Which page this preload is serving, and the calls only the main window may make (IPC-01).
 *
 * The exclusive onboarding page loads the same renderer bundle and this same preload, but main authorizes
 * conversation and meeting-start IPC for the main window only. Sent from the onboarding page (or from the page left
 * behind when onboarding hands over to the overlay) those calls are refused as wrong-window and audited as noise.
 * Main's sender authorization is unchanged; the page simply never sends what it would be refused.
 */
export type WindowRole = 'main' | 'onboarding'

/** The exclusive onboarding page is the renderer document stamped `?exclusiveOnboarding=1` by main. */
export function windowRoleFromUrl(href: string | undefined): WindowRole {
  if (!href) return 'main'
  try {
    return new URL(href).searchParams.get('exclusiveOnboarding') === '1' ? 'onboarding' : 'main'
  } catch {
    // An unparseable location that still carries the exclusive stamp must not get the main bridge.
    // Ordinary garbage, and a missing href above, stay main so unit tests and the IPC-01 contract hold.
    return href.includes('exclusiveOnboarding=1') ? 'onboarding' : 'main'
  }
}

const UNAVAILABLE = { ok: false, reason: 'unavailable' } as const

/** The `conversations` bridge as a refusal that never reaches main, for a role that may not call it. */
function refusedConversations<T extends object>(bridge: T): T {
  const refused: Record<string, () => Promise<typeof UNAVAILABLE>> = {}
  for (const name of Object.keys(bridge)) refused[name] = async () => UNAVAILABLE
  return refused as unknown as T
}

const IDLE_MEETING_PHASE = { phase: 'idle' as const, startedAt: null, generation: 0, endedBy: null }

/** Replaces the main-only bridges on a page that is not the main window; the main role gets the api untouched. */
export function gateMainOnlyApis<T extends { conversations: object }>(role: WindowRole, api: T): T {
  if (role === 'main') return api
  const gated = { ...api, conversations: refusedConversations(api.conversations) } as T & {
    getMeetingPhase?: () => Promise<typeof IDLE_MEETING_PHASE>
    transitionMeetingPhase?: (...args: unknown[]) => Promise<boolean>
    onMeetingPhaseChanged?: (...args: unknown[]) => () => void
  }
  if ('getMeetingPhase' in api) gated.getMeetingPhase = async () => IDLE_MEETING_PHASE
  if ('transitionMeetingPhase' in api) gated.transitionMeetingPhase = async () => false
  if ('onMeetingPhaseChanged' in api) gated.onMeetingPhaseChanged = () => () => undefined
  return gated
}

const CANCEL_CHANNEL = {
  meeting: IPC.meetingStartActivationCancel,
  command: IPC.commandMicActivationCancel,
  conversation: CONVERSATION_IPC.startActivationCancel
} as const

/** This page's role, read from its own URL. A page with no location (a unit test) is the main window. */
export const currentWindowRole = (): WindowRole =>
  windowRoleFromUrl((globalThis as { location?: { href?: string } }).location?.href)

/**
 * The drop for an unmarked click: the main window always tells main to revoke any activation grant, because main can
 * hold one this page never observed (the hotkey path, or one past a readiness check), and revocation is a security
 * control that must not narrow. The onboarding page never sends it: main refuses it as wrong-window. Returns the new
 * pending observation (always null).
 */
export function createActivationDrop(
  ipc: { invoke(channel: string): Promise<unknown> },
  role: WindowRole = currentWindowRole()
): (pending: Promise<boolean> | null, kind: keyof typeof CANCEL_CHANNEL) => null {
  return (_pending, kind) => {
    if (role === 'main') void ipc.invoke(CANCEL_CHANNEL[kind]).catch(() => false)
    return null
  }
}
