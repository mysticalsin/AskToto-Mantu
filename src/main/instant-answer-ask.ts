/**
 * instant-answer-ask.ts: the ask handler's seam for exact arithmetic (see shared/instant-answer.ts).
 *
 * A hit is delivered through the ask's own turn with the same three events a provider answer uses (meta, delta, done),
 * so the renderer, conversation memory, history, chimes and copy behave as for a model answer. No provider is chosen,
 * no context is gathered and no request is audited as `provider.request`. A miss returns false and the ask goes on.
 */
import { IPC, type AskStart } from '@shared/ipc'
import { instantAnswer } from '@shared/instant-answer'
import type { ProviderId } from '@shared/providers'
import { askTiming } from './ask-stream-registry'
import { auditLog } from './logger'

export interface InstantAskDeps {
  /** Audit sink; the line carries a duration only, never the prompt. */
  audit(event: 'ask.instant', detail: { ms: number }): void
  /** Marks the first visible text for the ask's latency timing. */
  firstVisible(id: string): void
  now?(): number
}

const liveDeps: InstantAskDeps = {
  audit: (event, detail) => auditLog(event, detail),
  firstVisible: (id) => askTiming.firstVisible(id)
}

export function answerInstantly(
  req: AskStart,
  turn: { send(channel: string, payload: unknown): boolean },
  settings: { provider: ProviderId; askFollowUpMemory: boolean },
  deps: InstantAskDeps = liveDeps
): boolean {
  if (req.agentOverride || req.providerOverride || req.kind === 'factcheck') return false
  // A Dust conversation lives server side: an instant turn would be missing from it on the next follow-up.
  if (settings.provider === 'dust' && settings.askFollowUpMemory) return false
  const now = deps.now ?? Date.now
  const startedAt = now()
  const text = instantAnswer({
    prompt: req.prompt,
    mode: req.mode,
    depth: req.depth,
    inputOrigin: req.inputOrigin,
    hasAttachments: (req.attachmentIds?.length ?? 0) > 0,
    hasScreenContext: !!req.image || !!req.visionEvidence || !!req.wantsScreenContext
  })
  if (text === null) return false
  // `instant`: computed on this device, so no provider is credited with it (the byline reads "Instant answer").
  turn.send(IPC.streamMeta, { id: req.id, provider: settings.provider, tier: 'base', instant: true })
  deps.firstVisible(req.id)
  turn.send(IPC.streamDelta, { id: req.id, text })
  turn.send(IPC.streamDone, { id: req.id })
  deps.audit('ask.instant', { ms: now() - startedAt })
  return true
}
