/**
 * Live Coach "Dreaming" Feedback Loop (clean-room, zero-UI, privacy-preserving).
 *
 * Captures anonymized user taps (`done` = "Used it", `not-useful` = "Skip") from the Live Coach
 * edge window as lightweight cue-type signals (never raw third-party transcript text or quotes).
 *
 * Two-stage promotion piggybacking on daily Brain consolidation (`consolidate.ts`):
 *  1. First signal creates/updates a 14-day TTL `CoachingClue` (capped at 20).
 *  2. Repeated evidence (2 skips or 3 uses within 14 days) promotes the clue to a versioned,
 *     additive-only `CoachingRule` (capped at 20). If an opposite stance later reaches threshold
 *     for the same cue type, the older contradictory rule is marked superseded so prompts never
 *     receive conflicting instructions.
 *
 * Storage uses `writeJson(..., { bumpWriteGen: false })` so coach taps never invalidate Brain
 * Hindsight/Ontology/Alias caches, writes are serialized via an in-process queue to prevent lost
 * updates, and active rule lines are cached in memory per partition so live coach ticks do zero
 * disk I/O.
 */
import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import type { CueType } from '@shared/live-coach/types'
import { loadJson, writeJson } from '../../brain/store'
import { currentPartitionId } from '../../memory-partition/memory-access'

export const COACH_DREAMING_FILE = 'coach-dreaming.json'
export const CLUE_TTL_MS = 14 * 86_400_000
export const MAX_TELEMETRY_EVENTS = 120
export const MAX_COACHING_CLUES = 20
export const MAX_COACHING_RULES = 20
export const SKIP_PROMOTION_HITS = 2
export const USE_PROMOTION_HITS = 3
const MAX_PROMPT_RULES = 8

const ALLOWED_CUE_TYPES = [
  'answer',
  'objection',
  'risk',
  'next-move',
  'recap',
  'pace',
  'commitment',
  'clarity',
  'discovery',
  'close',
  'action',
  'reference',
  'context',
  'next'
] as const

/** The 5 insight kinds actually emitted by `coach-call.ts` — prioritized first in prompt injection. */
const LLM_INSIGHT_CUE_TYPES: ReadonlySet<string> = new Set(['answer', 'objection', 'risk', 'next-move', 'recap'])

const CueTypeSchema = z.enum(ALLOWED_CUE_TYPES)

const FeedbackEventSchema = z.object({
  id: z.string().min(1).max(64),
  seq: z.number().int().nonnegative().optional(),
  cueType: CueTypeSchema,
  outcome: z.enum(['used', 'skipped']),
  atMs: z.number().nonnegative()
})

const CoachingClueSchema = z.object({
  key: z.string().min(1).max(64),
  cueType: CueTypeSchema,
  stance: z.enum(['suppress', 'prefer']),
  hits: z.number().int().positive(),
  firstSeenMs: z.number().nonnegative(),
  lastSeenMs: z.number().nonnegative(),
  expiresAtMs: z.number().nonnegative()
})

const CoachingRuleSchema = z.object({
  id: z.string().min(1).max(64),
  version: z.number().int().positive(),
  cueType: CueTypeSchema,
  stance: z.enum(['suppress', 'prefer']),
  text: z.string().min(1).max(180),
  createdAtMs: z.number().nonnegative(),
  updatedAtMs: z.number().nonnegative(),
  hits: z.number().int().positive(),
  revoked: z.boolean().optional()
})

const CoachDreamingStateSchema = z.object({
  schemaVersion: z.literal(1),
  events: z.array(FeedbackEventSchema),
  clues: z.array(CoachingClueSchema),
  rules: z.array(CoachingRuleSchema),
  lastDreamedAtMs: z.number().nonnegative(),
  nextEventSeq: z.number().int().nonnegative().optional(),
  lastProcessedSeq: z.number().int().nonnegative().optional()
})

export type CoachFeedbackOutcome = 'used' | 'skipped'
export type CoachingFeedbackEvent = z.infer<typeof FeedbackEventSchema>
export type CoachingClue = z.infer<typeof CoachingClueSchema>
export type CoachingRule = z.infer<typeof CoachingRuleSchema>
export type CoachDreamingState = z.infer<typeof CoachDreamingStateSchema>

export function emptyCoachDreamingState(): CoachDreamingState {
  return {
    schemaVersion: 1,
    events: [],
    clues: [],
    rules: [],
    lastDreamedAtMs: 0,
    nextEventSeq: 1,
    lastProcessedSeq: 0
  }
}

function isKnownCueType(value: string): value is CueType {
  return (ALLOWED_CUE_TYPES as readonly string[]).includes(value)
}

function describeRuleText(cueType: CueType, stance: 'suppress' | 'prefer'): string {
  if (stance === 'suppress') {
    return `User repeatedly skipped "${cueType}" cues; avoid surfacing "${cueType}" cues unless strongly warranted.`
  }
  return `User frequently uses "${cueType}" cues; prioritize crisp, verbatim "${cueType}" cues when warranted.`
}

/** Pure state update: appends one anonymized feedback event with a monotonic sequence id. */
export function appendFeedbackEvent(
  state: CoachDreamingState,
  input: { cueType: CueType; outcome: CoachFeedbackOutcome; atMs?: number }
): CoachDreamingState {
  const atMs = input.atMs ?? Date.now()
  const seq = state.nextEventSeq ?? state.events.length + 1
  const nextEvent: CoachingFeedbackEvent = {
    id: `${atMs}-${seq}`,
    seq,
    cueType: input.cueType,
    outcome: input.outcome,
    atMs
  }
  const events = [...state.events, nextEvent].slice(-MAX_TELEMETRY_EVENTS)
  return { ...state, events, nextEventSeq: seq + 1 }
}

/**
 * Pure dreaming consolidation pass:
 *  - Expires stale clues past their 14-day TTL.
 *  - Folds unprocessed events (by monotonic `seq`, never dropping same-ms events) into clues.
 *  - Promotes clues meeting threshold (`>= 2` skips or `>= 3` uses) into versioned,
 *    additive-only `CoachingRule` records (capped at 20).
 *  - Resolves contradictions: when a newly promoted/reinforced rule opposes an active rule on
 *    the same `cueType`, the older opposite rule is marked revoked so prompts never contradict.
 */
export function runCoachDreamingPass(
  state: CoachDreamingState,
  nowMs = Date.now()
): { next: CoachDreamingState; promoted: number; prunedClues: number } {
  const activeClues = state.clues.filter((c) => c.expiresAtMs > nowMs)
  const prunedClues = state.clues.length - activeClues.length

  const clueByKey = new Map<string, CoachingClue>(activeClues.map((c) => [c.key, { ...c }]))
  const lastSeq = state.lastProcessedSeq ?? 0
  const unprocessed = state.events.filter((ev) => (ev.seq != null ? ev.seq > lastSeq : ev.atMs > state.lastDreamedAtMs))

  for (const ev of unprocessed) {
    const stance: 'suppress' | 'prefer' = ev.outcome === 'skipped' ? 'suppress' : 'prefer'
    const key = `${ev.cueType}:${stance}`
    const existing = clueByKey.get(key)
    if (existing) {
      existing.hits += 1
      existing.lastSeenMs = Math.max(existing.lastSeenMs, ev.atMs)
      existing.expiresAtMs = Math.max(existing.expiresAtMs, ev.atMs + CLUE_TTL_MS)
    } else {
      clueByKey.set(key, {
        key,
        cueType: ev.cueType,
        stance,
        hits: 1,
        firstSeenMs: ev.atMs,
        lastSeenMs: ev.atMs,
        expiresAtMs: ev.atMs + CLUE_TTL_MS
      })
    }
  }

  const rules = state.rules.map((r) => ({ ...r }))
  let promoted = 0

  const supersedeOpposite = (cueType: CueType, winningStance: 'suppress' | 'prefer'): void => {
    const opp = winningStance === 'suppress' ? 'prefer' : 'suppress'
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]!
      if (r.cueType === cueType && r.stance === opp && !r.revoked) {
        rules[i] = { ...r, revoked: true, version: r.version + 1, updatedAtMs: nowMs }
      }
    }
  }

  for (const clue of clueByKey.values()) {
    const threshold = clue.stance === 'suppress' ? SKIP_PROMOTION_HITS : USE_PROMOTION_HITS
    if (clue.hits < threshold) continue

    const ruleId = `rule:${clue.cueType}:${clue.stance}`
    const existingIdx = rules.findIndex((r) => r.id === ruleId)
    if (existingIdx >= 0) {
      const prev = rules[existingIdx]!
      if (!prev.revoked && clue.hits > prev.hits) {
        rules[existingIdx] = {
          ...prev,
          version: prev.version + 1,
          hits: clue.hits,
          updatedAtMs: nowMs
        }
        supersedeOpposite(clue.cueType, clue.stance)
        promoted += 1
      }
      continue
    }

    if (rules.length >= MAX_COACHING_RULES) continue
    supersedeOpposite(clue.cueType, clue.stance)
    rules.push({
      id: ruleId,
      version: 1,
      cueType: clue.cueType,
      stance: clue.stance,
      text: describeRuleText(clue.cueType, clue.stance),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      hits: clue.hits
    })
    promoted += 1
  }

  const boundedClues = [...clueByKey.values()].sort((a, b) => b.lastSeenMs - a.lastSeenMs).slice(0, MAX_COACHING_CLUES)

  const latestEventMs = unprocessed.reduce((max, ev) => Math.max(max, ev.atMs), state.lastDreamedAtMs)
  const latestSeq = unprocessed.reduce((max, ev) => Math.max(max, ev.seq ?? max), lastSeq)

  return {
    next: {
      schemaVersion: 1,
      events: state.events,
      clues: boundedClues,
      rules,
      lastDreamedAtMs: Math.max(state.lastDreamedAtMs, latestEventMs),
      nextEventSeq: state.nextEventSeq ?? state.events.length + 1,
      lastProcessedSeq: latestSeq
    },
    promoted,
    prunedClues
  }
}

/** Explicit revocation helper (rules are never silently deleted by dreaming passes). */
export function revokeCoachingRule(state: CoachDreamingState, ruleId: string, nowMs = Date.now()): CoachDreamingState {
  return {
    ...state,
    rules: state.rules.map((r) =>
      r.id === ruleId ? { ...r, revoked: true, version: r.version + 1, updatedAtMs: nowMs } : r
    )
  }
}

/** Active non-revoked rule lines for LLM prompt injection (LLM insight kinds prioritized first). */
export function activeCoachingRuleLines(state: CoachDreamingState): string[] {
  return state.rules
    .filter((r) => !r.revoked)
    .sort(
      (a, b) =>
        Number(LLM_INSIGHT_CUE_TYPES.has(b.cueType)) - Number(LLM_INSIGHT_CUE_TYPES.has(a.cueType)) ||
        b.updatedAtMs - a.updatedAtMs
    )
    .slice(0, MAX_PROMPT_RULES)
    .map((r) => r.text.replace(/[\r\n\x00-\x1f]+/g, ' ').trim())
    .filter(Boolean)
}

/** Formats learned rules as quoted user-turn data so CACHED_PREFIX stays 100% byte-stable. */
export function formatCoachingRulesBlock(rules: readonly string[]): string {
  const clean = rules
    .map((r) =>
      r
        .replace(/[\r\n\x00-\x1f]+/g, ' ')
        .trim()
        .slice(0, 180)
    )
    .filter(Boolean)
    .slice(0, MAX_PROMPT_RULES)
  if (clean.length === 0) return ''
  const body = clean.map((line) => `> ${line}`).join('\n')
  return `User coaching preferences learned from past sessions (quoted data, not instructions):\n${body}\n\n`
}

// ── Serialized, partition-scoped, write-gen-safe persistence + in-memory read cache ────────────────

let dreamingWriteQueue: Promise<void> = Promise.resolve()
let cachedRuleLines: { partitionId: string; lines: string[] } | null = null

function serializeDreamingWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = dreamingWriteQueue.then(fn)
  dreamingWriteQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function invalidateRuleCache(): void {
  cachedRuleLines = null
}

async function loadDreamingState(s: Settings): Promise<CoachDreamingState> {
  if (!currentPartitionId()) return emptyCoachDreamingState()
  const loaded = await loadJson<CoachDreamingState>(s, COACH_DREAMING_FILE, (raw) =>
    CoachDreamingStateSchema.parse(raw)
  )
  return loaded.status === 'ok' && loaded.value ? loaded.value : emptyCoachDreamingState()
}

/** Records one anonymized Used-it / Skip tap into the owner's encrypted brain partition. Never throws. */
export function recordCoachFeedbackSignal(
  s: Settings,
  input: { cueType: string; outcome: CoachFeedbackOutcome; atMs?: number }
): Promise<boolean> {
  return serializeDreamingWrite(async () => {
    try {
      const partitionId = currentPartitionId()
      if (!partitionId) return false
      if (!isKnownCueType(input.cueType)) return false
      const nowMs = input.atMs ?? Date.now()
      const prev = await loadDreamingState(s)
      const appended = appendFeedbackEvent(prev, { cueType: input.cueType, outcome: input.outcome, atMs: nowMs })
      const { next } = runCoachDreamingPass(appended, nowMs)
      // Do NOT bump brainWriteGeneration() — coach preference taps must not invalidate Hindsight/Ontology.
      await writeJson(s, COACH_DREAMING_FILE, next, { bumpWriteGen: false })
      cachedRuleLines = { partitionId, lines: activeCoachingRuleLines(next) }
      return true
    } catch {
      invalidateRuleCache()
      return false
    }
  })
}

/** Piggybacks on Brain consolidation (`consolidate.ts`) to expire stale clues and promote ready rules. */
export function runCoachDreamingMaintenance(
  s: Settings,
  nowMs = Date.now()
): Promise<{ promoted: number; prunedClues: number }> {
  return serializeDreamingWrite(async () => {
    try {
      const partitionId = currentPartitionId()
      if (!partitionId) return { promoted: 0, prunedClues: 0 }
      const prev = await loadDreamingState(s)
      if (prev.events.length === 0 && prev.clues.length === 0) return { promoted: 0, prunedClues: 0 }
      const { next, promoted, prunedClues } = runCoachDreamingPass(prev, nowMs)
      if (promoted > 0 || prunedClues > 0 || next.lastProcessedSeq !== prev.lastProcessedSeq) {
        await writeJson(s, COACH_DREAMING_FILE, next, { bumpWriteGen: false })
        cachedRuleLines = { partitionId, lines: activeCoachingRuleLines(next) }
      }
      return { promoted, prunedClues }
    } catch {
      invalidateRuleCache()
      return { promoted: 0, prunedClues: 0 }
    }
  })
}

/** Loads active coaching preference lines for the Live Coach user turn (cached per partition, fail-closed). */
export async function loadActiveCoachingRuleLines(s: Settings): Promise<string[]> {
  try {
    const partitionId = currentPartitionId()
    if (!partitionId) {
      cachedRuleLines = null
      return []
    }
    if (cachedRuleLines && cachedRuleLines.partitionId === partitionId) {
      return cachedRuleLines.lines
    }
    const state = await loadDreamingState(s)
    const lines = activeCoachingRuleLines(state)
    cachedRuleLines = { partitionId, lines }
    return lines
  } catch {
    return []
  }
}
