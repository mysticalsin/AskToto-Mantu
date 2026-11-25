import type { CoachActionProposal } from '@shared/live-coach/types'

/** The confirm-gated push the app already has. It shows the owner's confirm step in main before anything is written. */
export type PushFn = (payload: {
  connectionId: CoachActionProposal['connectionId']
  toolName: string
  args: CoachActionProposal['args']
}) => Promise<{ ok: boolean; error?: string }>

const out = new Set<string>()

/**
 * The only place a suggested action is sent, and only from the person's click on the cue's button. It hands exactly
 * the proposal to the existing confirm-gated push (which asks again, in main, before anything is written) and sends
 * nothing else. A second click while the first is out does nothing. True only when the push went through.
 */
export async function confirmCueAction(cue: { action?: CoachActionProposal }, push: PushFn): Promise<boolean> {
  const a = cue.action
  if (!a) return false
  const key = `${a.connectionId}|${a.toolName}|${a.args.title}`
  if (out.has(key)) return false
  out.add(key)
  try {
    const result = await push({ connectionId: a.connectionId, toolName: a.toolName, args: a.args })
    return result.ok === true
  } catch {
    return false
  } finally {
    out.delete(key)
  }
}
