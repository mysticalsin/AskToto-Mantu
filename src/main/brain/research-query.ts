import { typedScreenUse } from '@shared/general-answer-cache'
import { LAST_THEM_SLOT, TRANSCRIPT_SLOT } from '@shared/session-context-request'
import { redactSecrets } from '@shared/redact'
import type { AskStart } from '@shared/ipc'

/** The most characters of the owner's question that may go to a research tool. */
const MAX_RESEARCH_QUERY_CHARS = 4_000

/**
 * CAP-30: the one string that may leave the device as a research query, or `undefined` for "do not research".
 *
 * Call it BEFORE `applyAskContext`, which fills the live meeting transcript into `req.prompt`. After that call the prompt
 * is no longer only the owner's words, so nothing built from it may go to a third-party tool. Research is allowed only
 * for a plain Ask the owner typed: the renderer marks it `inputOrigin: 'user-typed'` (a positive mark, not a default), and
 * the request carries no conversation context, no transcript slot, no redacted (transcript-derived) prompt, no image, no
 * pinned agent or provider (a cascaded follow-up), and is not a suggest, vision, fact-check or ambient turn. A question
 * about the screen stays here as well: its words alone say nothing to a tool. Most typed questions only take the screen
 * along in case it helps the answer, and those are asked. Secrets are redacted from the captured text.
 */
export function ownerTypedResearchQuery(req: AskStart): string | undefined {
  if (req.mode !== 'answer' || req.kind === 'factcheck' || req.outputIntent === 'ambient') return undefined
  if (req.inputOrigin !== 'user-typed' || req.redactPrompt || req.conversationReply) return undefined
  if (req.context || req.image || req.agentOverride || req.providerOverride) return undefined
  const prompt = req.prompt ?? ''
  if (prompt.includes(TRANSCRIPT_SLOT) || prompt.includes(LAST_THEM_SLOT)) return undefined
  if (req.wantsScreenContext && typedScreenUse(prompt) === 'asks') return undefined
  const query = redactSecrets(prompt).trim().slice(0, MAX_RESEARCH_QUERY_CHARS)
  return query || undefined
}
