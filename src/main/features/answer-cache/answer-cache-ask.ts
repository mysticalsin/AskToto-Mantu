/**
 * answer-cache-ask.ts: the ask handler's seam for zero-token general-question caching.
 *
 * Follows the same three-event stream contract as `instant-answer-ask.ts` (meta -> delta -> done)
 * so the renderer, conversation memory, history, rating, and copy behave identically to an LLM turn.
 * Emits strictly zero-content audit and Operator telemetry (`inputTokens: 0`, `outputTokens: 0`,
 * `cacheRead: savedTokens`, `cacheStatus: 'hit'`).
 */
import {
  canonicalizeGeneralPrompt,
  estimateTokensForText,
  evaluateGeneralCacheEligibility,
  isCacheableGeneralAnswer,
  type GeneralCacheKey,
  type CachedGeneralAnswer
} from '@shared/general-answer-cache'
import { DEFAULT_SETTINGS, IPC, type AskStart, type Settings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { GeneralAnswerCachePort } from './general-answer-cache-store'

export interface AnswerCacheAskDeps {
  cache: GeneralAnswerCachePort
  audit(event: 'ask.cache.hit' | 'ask.cache.store', detail: Record<string, unknown>): void
  firstVisible(id: string): void
  recordOperatorHit(detail: { id: string; ttftMs: number; totalMs: number; savedTokens: number; prompt: string }): void
  now?(): number
}

export interface AnswerCacheContextFlags {
  listeningActive: boolean
  hasBrainContext: boolean
  hasResearchContext: boolean
  hasScreenContext: boolean
}

/**
 * Turns that can change what this question means. A conversation that holds only this same question changes nothing,
 * so a repeat is served instead of paid for again (follow-up memory is on by default).
 */
function priorTurns(req: AskStart): number {
  const history = req.history ?? []
  const asked = canonicalizeGeneralPrompt(req.prompt)
  const questions = history.filter((t) => t.role === 'user')
  // With no question left in the history, what the answer in it was about is unknown.
  const onlyRepeats = questions.length > 0 && questions.every((t) => canonicalizeGeneralPrompt(t.content) === asked)
  return onlyRepeats ? 0 : history.length
}

/** Build a reusable eligibility decision for BOTH lookup (before LLM) and store (after LLM). */
export function resolveGeneralCacheCandidate(
  req: AskStart,
  s: Pick<
    Settings,
    | 'generalAnswerCache'
    | 'mode'
    | 'systemPrompt'
    | 'modePrompts'
    | 'contextDocs'
    | 'provider'
    | 'askFollowUpMemory'
    | 'outputLanguage'
    | 'askCaveman'
    | 'profile'
    | 'codingLevel'
  >,
  flags: AnswerCacheContextFlags,
  opts: { ignoreBypass?: boolean; fromMeetings?: boolean } = {}
): GeneralCacheKey | null {
  const modePrompt = (s.modePrompts?.[s.mode] ?? '').trim()
  const generalDocs = s.contextDocs?.general ?? []
  const verdict = evaluateGeneralCacheEligibility({
    enabled: s.generalAnswerCache !== false,
    mode: req.mode,
    prompt: req.prompt,
    bypassCache: opts.ignoreBypass ? false : req.bypassCache,
    depth: req.depth,
    kind: req.kind,
    agentOverride: req.agentOverride,
    providerOverride: req.providerOverride,
    listeningActive: flags.listeningActive,
    historyLength: priorTurns(req),
    hasAttachments: (req.attachmentIds?.length ?? 0) > 0,
    hasImage: Boolean(req.image || req.visionImage),
    hasVisionEvidence: Boolean(req.visionEvidence),
    wantsScreenContext: Boolean(req.wantsScreenContext),
    hasScreenContext: flags.hasScreenContext || Boolean(req.screenContext),
    hasTranscript: Boolean(req.transcript?.trim()),
    hasMeetingContext: Boolean(req.context),
    hasBrainContext: flags.hasBrainContext || Boolean(req.brainContext),
    hasResearchContext: flags.hasResearchContext || Boolean(req.researchContext),
    conversationMode: s.mode,
    hasCustomSystemPrompt:
      Boolean(s.systemPrompt?.trim()) && s.systemPrompt.trim() !== DEFAULT_SETTINGS.systemPrompt.trim(),
    hasCustomModePrompt: modePrompt.length > 0,
    hasGeneralContextDocs: generalDocs.length > 0,
    provider: s.provider,
    askFollowUpMemory: s.askFollowUpMemory,
    outputLanguage: s.outputLanguage,
    askCaveman: s.askCaveman,
    persona: JSON.stringify([s.profile, s.codingLevel]),
    fromMeetings: opts.fromMeetings
  })
  return verdict.eligible ? verdict.key : null
}

/**
 * Attempt to answer an eligible standalone general question from the local sealed answer cache.
 * Returns `true` when delivered (caller MUST return early and skip LLM dispatch).
 */
export async function tryAnswerFromGeneralCache(
  req: AskStart,
  turn: { send(channel: string, payload: unknown): boolean },
  settings: { provider: ProviderId },
  key: GeneralCacheKey | null,
  deps: AnswerCacheAskDeps,
  accept?: (entry: CachedGeneralAnswer) => Promise<boolean>
): Promise<boolean> {
  if (!key) return false
  const now = deps.now ?? Date.now
  const startedAt = now()
  let hit
  try {
    hit = await deps.cache.lookup(key, undefined, accept)
  } catch {
    return false
  }
  if (!hit) return false

  const savedTokens = hit.entry.savedInputTokens + hit.entry.savedOutputTokens
  const ttftMs = Math.max(1, now() - startedAt)
  turn.send(IPC.streamMeta, {
    id: req.id,
    provider: settings.provider,
    tier: 'base',
    cached: true,
    cachedAt: hit.entry.createdAt,
    savedTokens
  })
  deps.firstVisible(req.id)
  turn.send(IPC.streamDelta, { id: req.id, text: hit.entry.answer })
  turn.send(IPC.streamDone, {
    id: req.id,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: savedTokens,
    cacheStatus: 'hit'
  })
  const totalMs = Math.max(1, now() - startedAt)
  deps.audit('ask.cache.hit', {
    ms: totalMs,
    matchKind: hit.matchKind,
    savedTokens
  })
  deps.recordOperatorHit({
    id: req.id,
    ttftMs,
    totalMs,
    savedTokens,
    prompt: req.prompt
  })
  return true
}

/** Persist a verified general LLM answer into the sealed local cache (best-effort, never throws). */
export async function recordGeneralAnswerToCache(
  key: GeneralCacheKey | null,
  prompt: string,
  answer: string,
  usage: { inputTokens?: number; outputTokens?: number },
  deps: Pick<AnswerCacheAskDeps, 'cache' | 'audit'> & { answeredBy?: CachedGeneralAnswer['answeredBy'] }
): Promise<boolean> {
  if (!key) return false
  if (!isCacheableGeneralAnswer(answer)) return false
  const inputTokens =
    typeof usage.inputTokens === 'number' && usage.inputTokens > 0
      ? usage.inputTokens
      : estimateTokensForText(prompt) + 120
  const outputTokens =
    typeof usage.outputTokens === 'number' && usage.outputTokens > 0
      ? usage.outputTokens
      : estimateTokensForText(answer)
  try {
    const stored = await deps.cache.put(key, answer.trim(), { inputTokens, outputTokens, answeredBy: deps.answeredBy })
    if (stored) {
      deps.audit('ask.cache.store', { inputTokens, outputTokens })
    }
    return stored
  } catch {
    return false
  }
}
