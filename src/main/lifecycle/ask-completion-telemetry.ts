import type { AskMarks } from '@shared/ask-marks'
import type { AskStart, Settings } from '@shared/ipc'
import type { CacheBadge, CacheTtl } from '@shared/operator'
import type { ProviderId } from '@shared/providers'
import { GENERAL_CACHE_MAX_ANSWER_CHARS, type GeneralCacheKey } from '@shared/general-answer-cache'
import { isBuiltinConversationMode } from '@shared/mode-skills'
import { classifyQuestionType } from '@shared/question-type'
import { recordGeneralAnswerToCache, type GeneralAnswerCachePort } from '../features/answer-cache'
import { loadVerifiedSkill } from '../mode-skills'
import { pathTagForSeatProvider, recordOperatorAsk } from '../operator-ingest'

export type AskStreamUsage = {
  inputTokens?: number
  outputTokens?: number
  cacheRead?: number
  cacheWrite?: number
  cacheUncached?: number
  cacheStatus?: CacheBadge
  cacheTtl?: CacheTtl
}

export interface AskCacheHitTelemetryInput {
  settings: Settings
  mode: AskStart['mode']
  askId: string
  ttftMs: number
  totalMs: number
  savedTokens: number
  questionType: ReturnType<typeof classifyQuestionType>
}

export function recordOperatorCacheHitAsk(input: AskCacheHitTelemetryInput): void {
  const { settings, mode, askId, ttftMs, totalMs, savedTokens, questionType } = input
  void recordOperatorAsk(settings, {
    id: askId,
    mode,
    provider: 'local',
    model: 'general-answer-cache',
    ttftMs,
    totalMs,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: savedTokens,
    cacheStatus: 'hit',
    outcome: 'answered',
    questionType,
    vision: false,
    pathTag: 'seat-local'
  })
}

export interface AskDoneTelemetryInput {
  req: AskStart & AskMarks
  settings: Settings
  provider: ProviderId
  model: string
  tier: string
  viaOperator: boolean
  /** The cheap model handed this question over. */
  steppedUp?: boolean
  ttftMs: number | undefined
  startedAt: number
  usage: AskStreamUsage
  cacheWriteKey: GeneralCacheKey | null
  cacheAnswerChars: number
  cacheAnswerChunks: string[]
  generalAnswerCache: GeneralAnswerCachePort
  auditLog: (event: string, meta: Record<string, unknown>) => void
  sendDone: (payload: { id: string } & AskStreamUsage) => void
  noteQualifyingUse: (mode: AskStart['mode'], prompt?: string, transcript?: string) => void
}

/**
 * Records audit + Operator telemetry, sends IPC.streamDone, populates the general answer cache
 * when eligible, and fires the qualifying-use trial hook on a completed ask stream.
 */
export function finalizeSuccessfulAskStream(input: AskDoneTelemetryInput): void {
  const {
    req,
    settings,
    provider,
    model,
    tier,
    viaOperator,
    steppedUp = false,
    ttftMs,
    startedAt,
    usage,
    cacheWriteKey,
    cacheAnswerChars,
    cacheAnswerChunks,
    generalAnswerCache,
    auditLog,
    sendDone,
    noteQualifyingUse
  } = input

  const totalMs = Date.now() - startedAt
  auditLog('provider.request', {
    provider,
    model,
    mode: req.mode,
    tier,
    steppedUp,
    phase: 'done',
    ttftMs,
    totalMs,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    cacheUncached: usage.cacheUncached,
    cacheStatus: usage.cacheStatus,
    cacheTtl: usage.cacheTtl
  })

  let skillId: string | undefined
  let skillVersion: string | undefined
  if (req.mode === 'answer' || req.mode === 'vision') {
    try {
      const skill = loadVerifiedSkill(isBuiltinConversationMode(settings.mode) ? settings.mode : 'humanizer')
      skillId = skill.id
      skillVersion = skill.version
    } catch {
      /* integrity errors already fail closed on the ask path */
    }
  }

  void recordOperatorAsk(settings, {
    id: req.id,
    mode: req.mode,
    skillId,
    skillVersion,
    provider,
    model,
    ttftMs,
    totalMs,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    cacheUncached: usage.cacheUncached,
    cacheStatus: usage.cacheStatus,
    cacheTtl: usage.cacheTtl,
    outcome: 'answered',
    // Do not pass the prompt to telemetry. Empty/background prompts remain honestly 'unknown'.
    questionType: classifyQuestionType(req.prompt, { vision: req.mode === 'vision' || req.aboutScreen }),
    vision: req.mode === 'vision' || req.aboutScreen === true,
    pathTag: pathTagForSeatProvider(provider, viaOperator)
  })

  sendDone({ id: req.id, ...usage })

  if (
    cacheWriteKey &&
    cacheAnswerChars <= GENERAL_CACHE_MAX_ANSWER_CHARS &&
    // An answer from meetings needs its notes to have gone with the question; a general one must have had none.
    Boolean(req.brainContext) === Boolean(cacheWriteKey.basis?.meetings) &&
    !req.researchContext &&
    !req.screenContext
  ) {
    const answeredBy = { provider, model, tier, steppedUp }
    void recordGeneralAnswerToCache(cacheWriteKey, req.prompt, cacheAnswerChunks.join(''), usage, {
      cache: generalAnswerCache,
      audit: (event, detail) => auditLog(event, detail),
      answeredBy
    })
  }

  noteQualifyingUse(req.mode, req.prompt, req.transcript)
}
