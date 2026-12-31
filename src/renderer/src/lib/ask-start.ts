import type { AskStart } from '@shared/ipc'
import type { AskRequest } from './ask-types'

/**
 * The ask:start payload for one run. `outputIntent` marks an unsolicited (ambient) ask so main's quiet gate can
 * hold it, and one prepared unseen, which quiet refuses for good; a missing value is a direct owner request, which
 * is never suppressed.
 */
export function buildAskStart(id: string, req: AskRequest): AskStart {
  return {
    id,
    mode: req.mode,
    outputIntent: req.outputIntent ?? 'direct',
    prompt: req.prompt ?? '',
    inputOrigin: req.inputOrigin,
    image: req.image,
    transcript: req.transcript,
    recapMode: req.recapMode,
    context: req.context,
    depth: req.depth,
    bypassCache: req.bypassCache,
    kind: req.kind,
    routeOn: req.routeOn,
    redactPrompt: req.redactPrompt,
    agentOverride: req.agentOverride,
    providerOverride: req.providerOverride,
    wantsScreenContext: req.wantsScreenContext,
    history: req.history ?? [],
    conversationReply: req.conversationReply
  }
}
