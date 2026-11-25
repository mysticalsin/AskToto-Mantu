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
    return 'main'
  }
}

const UNAVAILABLE = { ok: false, reason: 'unavailable' } as const

/** The `conversations` bridge as a refusal that never reaches main, for a role that may not call it. */
function refusedConversations<T extends object>(bridge: T): T {
  const refused: Record<string, () => Promise<typeof UNAVAILABLE>> = {}
  for (const name of Object.keys(bridge)) refused[name] = async () => UNAVAILABLE
  return refused as unknown as T
}

/** Replaces the main-only bridges on a page that is not the main window; the main role gets the api untouched. */
export function gateMainOnlyApis<T extends { conversations: object }>(role: WindowRole, api: T): T {
  if (role === 'main') return api
  return { ...api, conversations: refusedConversations(api.conversations) }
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
 * The drop for a pending activation observation: an unmarked click clears it, and tells main to drop its grant only
 * from the main window and only when this page actually has one pending. Anything else is a call main can only refuse.
 * Returns the new pending value (always null).
 */
export function createActivationDrop(
  ipc: { invoke(channel: string): Promise<unknown> },
  role: WindowRole = currentWindowRole()
): (pending: Promise<boolean> | null, kind: keyof typeof CANCEL_CHANNEL) => null {
  return (pending, kind) => {
    if (role === 'main' && pending !== null) void ipc.invoke(CANCEL_CHANNEL[kind]).catch(() => false)
    return null
  }
}
