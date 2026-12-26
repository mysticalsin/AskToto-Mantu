/**
 * ask-memory.ts: one ask's look into the saved answers, and what it may save.
 *
 * The first look runs before the second brain and the screen are read. A saved general answer is served there only
 * while the brain is as it was when the brain had nothing on this question; after a change the brain is read first.
 * An answer built on meetings is served only while every source behind it still holds.
 */
import { wantsDepth } from '@shared/ask-difficulty'
import {
  type AnswerBasis,
  type CachedGeneralAnswer,
  type GeneralCacheKey,
  standsAlone
} from '@shared/general-answer-cache'
import type { AskStart, Settings } from '@shared/ipc'
import { classifyQuestionType } from '@shared/question-type'
import { meetingWithdrawals } from '../../infra/meeting-withdrawn'
import { settleWithin } from '../../lifecycle/settle-within'
import {
  type AnswerCacheAskDeps,
  type AnswerCacheContextFlags,
  resolveGeneralCacheCandidate,
  tryAnswerFromGeneralCache
} from './answer-cache-ask'

/** What the brain lookup found: the parts of its envelope that decide what may be saved. */
export interface BrainSaw {
  status: string
  sourceReferences: readonly { source: string; sourceRootId: string; sourceDigest: string }[]
  recordFingerprints?: NonNullable<AnswerBasis['meetings']>['records']
}

export interface AnswerProofs {
  /** Lets a change another device made count in the next `stamp`. */
  look(): Promise<void>
  /** Signed-in owner and brain revision; null when the brain cannot be checked, which is always a miss. */
  stamp(): string | null
  /** Changes when any saved meeting is added, edited, deleted or marked confidential. */
  corpus(): Promise<string>
  /** Every source and record behind the answer is unchanged, and none is confidential. */
  stillTrue(meetings: NonNullable<AnswerBasis['meetings']>): Promise<boolean>
}

export interface AskMemoryHost extends Pick<AnswerCacheAskDeps, 'cache' | 'audit' | 'firstVisible'> {
  req: AskStart
  settings: Settings
  turn: { send(channel: string, payload: unknown): boolean }
  listening: boolean
  proofs: AnswerProofs
  /** A grant, snapshot or remembered preference would join this question. */
  holdsContext(): Promise<boolean> | undefined
  /** A model better than the on-device one can answer now. */
  betterReady(): boolean
  operatorHit(hit: {
    settings: Settings
    mode: AskStart['mode']
    askId: string
    ttftMs: number
    totalMs: number
    savedTokens: number
    questionType: ReturnType<typeof classifyQuestionType>
  }): void
}

const RANK: Record<string, number> = { base: 0, think: 1, deep: 2 }
/** A saved answer that takes longer than this to check is not worth the wait: the question is answered afresh. */
const CHECK_MS = 2_000

export function createAskMemory(host: AskMemoryHost) {
  const { req, settings } = host
  // The question as the person sent it: later steps add context to req.prompt.
  const asked = { ...req }
  const withdrawals = meetingWithdrawals()
  const needs = settings.thinkingMode === 'always' || wantsDepth(req.prompt) ? RANK.think : RANK.base
  const idle: AnswerCacheContextFlags = {
    listeningActive: host.listening,
    hasBrainContext: false,
    hasResearchContext: false,
    hasScreenContext: false
  }
  let saw: BrainSaw | undefined
  let cut = false

  const keyFor = (from: AskStart, flags: AnswerCacheContextFlags, fromMeetings: boolean): GeneralCacheKey | null =>
    resolveGeneralCacheCandidate(from, settings, flags, { ignoreBypass: true, fromMeetings })

  // A complete question goes without the conversation: nothing said before can colour the answer, so the same
  // question is served from it next time. Only where the answer could be saved at all.
  if (req.history.length && standsAlone(req.prompt) && keyFor({ ...req, history: [] }, idle, false)) req.history = []

  async function holds(entry: CachedGeneralAnswer, general: boolean): Promise<boolean> {
    const { basis, answeredBy } = entry
    await host.proofs.look()
    const stamp = host.proofs.stamp()
    if (!basis || !answeredBy || stamp === null) return false
    if ((RANK[answeredBy.tier] ?? -1) < needs) return false
    if (answeredBy.provider === 'local' && host.betterReady()) return false
    if (basis.meetings) {
      return (
        basis.brain === stamp &&
        basis.meetings.corpus === (await host.proofs.corpus()) &&
        (await host.proofs.stillTrue(basis.meetings))
      )
    }
    if (!general) return false
    // The brain was just read and had nothing: the answer holds, and is marked for the brain as it is now.
    if (saw?.status === 'empty') basis.brain = stamp
    return basis.brain === stamp
  }

  return {
    /** True when a saved answer was delivered. Call with no flags first, then with what the gates attached. */
    async serve(flags?: Partial<AnswerCacheContextFlags>): Promise<boolean> {
      try {
        const now = { ...idle, ...flags }
        const general = keyFor(req, now, false)
        const key = general ?? keyFor(req, now, true)
        if (!key || cut || (saw && saw.status !== 'empty')) return false
        // "Ask again" means the saved answer was not good enough: it goes, whatever the fresh one brings.
        if (asked.bypassCache) {
          await host.cache.drop(key.exactKey)
          return false
        }
        if (await host.holdsContext()) return false
        return await tryAnswerFromGeneralCache(
          req,
          host.turn,
          settings,
          key,
          {
            cache: host.cache,
            audit: host.audit,
            firstVisible: host.firstVisible,
            recordOperatorHit: ({ id, ttftMs, totalMs, savedTokens, prompt }) =>
              host.operatorHit({
                settings,
                mode: req.mode,
                askId: id,
                ttftMs,
                totalMs,
                savedTokens,
                questionType: classifyQuestionType(prompt, { vision: false })
              })
          },
          (entry) => settleWithin(holds(entry, general !== null), CHECK_MS, 'the check took too long')
        )
      } catch {
        return false
      }
    },
    /** Told what the brain lookup returned; undefined means it was cut off. Returns it unchanged. */
    saw<T extends BrainSaw>(found: T | undefined): T | undefined {
      saw = found
      cut = !found && (req.mode === 'answer' || req.mode === 'vision')
      return found
    },
    skippedNotes: (): boolean => cut,
    /** The key this ask's answer may be saved under, or null. */
    async writeKey(flags: Partial<AnswerCacheContextFlags>): Promise<GeneralCacheKey | null> {
      try {
        const brain = host.proofs.stamp()
        if (brain === null || !saw || (await host.holdsContext())) return null
        const now = { ...idle, ...flags }
        if (saw.status === 'empty') {
          const key = keyFor(req, now, false)
          return key && { ...key, withdrawals, basis: { brain } }
        }
        const records = saw.recordFingerprints ?? []
        if (saw.status !== 'ready' || !saw.sourceReferences.length || !records.length) return null
        const key = keyFor(req, now, true)
        const sources = saw.sourceReferences.map(({ source, sourceRootId, sourceDigest }) => ({
          source,
          sourceRootId,
          sourceDigest
        }))
        if (!key) return null
        const corpus = await settleWithin(host.proofs.corpus(), CHECK_MS, 'the check took too long')
        const meetings = { corpus, sources, records }
        return { ...key, withdrawals, basis: { brain, meetings } }
      } catch {
        return null
      }
    }
  }
}
