import type { AskMode, BuiltinMode, ChatTurn } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { AskContextRequest } from '@shared/session-context-request'
import { typedScreenUse } from '@shared/general-answer-cache'

/** Ask lifecycle types. A leaf module so the ask helpers can name them without importing state.ts (no cycle). */

export interface AnswerState {
  id: string
  /** Stable identity of the card on screen: the ask id that produced it, kept when a rollback restores it. */
  cardId?: string
  /** Monotonic per `useAsk` instance; bumps on every visible card change (new card, rollback, clear). */
  revision?: number
  text: string
  streaming: boolean
  /** Missing is legacy/unspecified; only the current request's successful terminal event is complete. */
  completion?: 'pending' | 'complete' | 'incomplete'
  /** True only when the person pressed Stop (or Escape) on this run; an app-made cancel leaves it unset. */
  stoppedByUser?: boolean
  error: string | null
  prompt: string
  // User-facing header (the claim/question being asked). The `prompt` is the engineered scaffold that
  // goes to the model and must NEVER be shown; `label` is what the UI displays. Falls back to '' (hidden).
  label?: string
  kind?: 'answer' | 'factcheck' // drives the verdict-card rendering for fact-checks
  // True when this answer was grounded in a screenshot (req.mode === 'vision') — drives the "Viewed
  // screen" trust chip independent of `label`/`prompt`, so a real typed question can show as the header
  // AND still carry the trust chip (previously the chip only showed when label was the literal string
  // 'Viewed screen', which overwrote — and so could never coexist with — the user's actual question).
  usedScreen?: boolean
  // True only when this answer ASKED to see the screen and main reported nothing was attached (MQA-180).
  // A typed or spoken question never asks, so a false verdict on it is not a miss (MF-102): the
  // re-capture banner must not appear on a question that never captured.
  screenMissed?: boolean
  outputIntent?: AskRequest['outputIntent']
  // True only for AMBIENT auto-suggestions (req.mode === 'suggest'). Marks the card as auto-answer.
  // Ambient cards stay until Tony clicks or a new question replaces them. No TTL. Never auto-send.
  ephemeral?: boolean
  // Who is answering (from streamMeta, sent before any token) — lets the waiting UI name the brain
  // ("Asking your Dust agent…") instead of an anonymous spinner. Follows the latest retry/failover.
  provider?: ProviderId
  tier?: 'base' | 'think' | 'deep'
  /** The cheap model handed this question to the step-up model: the wait says so. */
  deeper?: boolean
  /** True when the answer was computed on this device: shown as "Instant answer", never as a provider's. */
  instant?: boolean
  /** True when served from the local general-question cache at 0 LLM tokens. */
  cached?: boolean
  /** When that saved answer was written. */
  cachedAt?: number
  /** The meeting notes took too long, so this answer was written without them. */
  brainSkipped?: boolean
  /** True from the send until the new ask's first output lands: the card shows Thinking, never the previous answer. */
  awaitingFirst?: boolean
  /** The conversation mode in effect when this request was sent: the mode its answer belongs to. */
  modeId?: string
}

/** How the card on screen ended, as the Answer component reads it. */
export function answerEnding(answer: AnswerState | null | undefined): AnswerState['completion'] | 'stopped' {
  if (answer?.completion === 'incomplete' && answer.stoppedByUser && !answer.error && !answer.streaming)
    return 'stopped'
  return answer?.completion
}

export interface AskRequest {
  mode: AskMode
  /** Missing is a direct request of the person. `ambient` shows itself; `prepared` is written unseen, for a later press. */
  outputIntent?: 'direct' | 'ambient' | 'prepared'
  /** G28: binds a conversation reply to its session and reply generation so main can route the spoken answer. */
  conversationReply?: { sessionId: string; replyGeneration: number }
  prompt?: string
  inputOrigin?: 'user-typed' | 'user-spoken-by-owner'
  label?: string
  kind?: 'answer' | 'factcheck'
  /** The user's own words, for tier routing only (never sent to a model); '' = a fixed coach action. */
  routeOn?: string
  /** When true, main runs secret-redaction over `prompt` (not just `transcript`). Set only when the
   *  prompt embeds transcript-derived text (e.g. the fact-check transcript fallback) — never on a
   *  user's typed question, which must never be altered. */
  redactPrompt?: boolean
  image?: string
  /** Saved-meeting transcript, for summary and recap only. Live conversation context is `context`: main derives it. */
  transcript?: string
  /** A saved meeting's own built-in mode, so its recap uses that mode's layout and not the current one. */
  recapMode?: BuiltinMode
  /** The conversation context main derives from its own ledger (a SessionContext snapshot); see session-context-request. */
  context?: AskContextRequest
  history?: ChatTurn[]
  depth?: 'deeper' // set by "Go deeper" → ask for a fuller answer than the brief default
  /** Skip the local general-question cache (set on Retry / "Ask fresh"). */
  bypassCache?: boolean
  agentOverride?: string // pins a specific Dust agent sId regardless of tier routing (e.g. Spotlight Ref)
  providerOverride?: ProviderId // forces this one request to a provider regardless of the active `provider` setting
  // Screen fast-path: answer using main's pre-analyzed, on-device screen context instead of a fresh capture.
  // A boolean intent only — main injects the actual description from its own cache (see screen-preprocess.ts).
  wantsScreenContext?: boolean
}

/** Where an answer came from, as main reported it: saved earlier, or written without the meeting notes. */
export function savedFlagsFromMeta(m: Pick<AnswerState, 'cached' | 'cachedAt' | 'brainSkipped'>) {
  return { cached: m.cached, cachedAt: m.cachedAt, brainSkipped: m.brainSkipped }
}

/**
 * Stream-meta screen flags. A miss is only a miss when this ask asked to see the screen
 * (vision, or wantsScreenContext), the same question as askedForScreen in the main process.
 * Anything other than a real boolean (absent, null, blank) is no verdict: the optimistic flag stands.
 */
export function screenFlagsFromMeta(
  usedScreen: boolean | undefined,
  req: { mode?: string; wantsScreenContext?: boolean; inputOrigin?: string; prompt?: string } | null | undefined
): { usedScreen: boolean; screenMissed: boolean } | undefined {
  if (typeof usedScreen !== 'boolean') return undefined
  // A typed question that never pointed at the screen only took it along in case it helped: nothing was missed.
  const tookAlong = req?.inputOrigin === 'user-typed' && typedScreenUse(req.prompt ?? '') !== 'asks'
  const asked = req?.mode === 'vision' || (req?.wantsScreenContext === true && !tookAlong)
  return { usedScreen, screenMissed: asked && !usedScreen }
}
