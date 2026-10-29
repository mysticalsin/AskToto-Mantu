import { assistantIdForMode } from './conversation-persistence'

/**
 * Which conversation thread a finished answer belongs to. It is the mode the request was SENT in (AnswerState.modeId),
 * not the mode selected when it finished. `current` is false when the mode changed while it ran: the answer is then
 * filed in its own mode's thread and must never become follow-up context for the current mode.
 */
export function answerThread(
  answerModeId: string | undefined,
  currentAssistantId: string
): { assistantId: string; current: boolean } {
  const assistantId = answerModeId ? assistantIdForMode(answerModeId) : currentAssistantId
  return { assistantId, current: assistantId === currentAssistantId }
}
