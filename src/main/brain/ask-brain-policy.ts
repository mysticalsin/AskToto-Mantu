/**
 * ASK-FR-26: which ask modes consult the owner's second brain (.brain, incl. Mantu Intelligence records), and with
 * what budget and wait cap. Pure: no I/O. The lookup itself is `buildBrainContextWithSources`; the wait is
 * `raceContextWait`; the dispatch-time wait is `contextWaitCapMs`. Each reads its numbers from here.
 */

/** Budget for one ask's whole brain slice (local knowledge, then server memory, then research). */
export const ASK_BRAIN_BUDGET_CHARS = 8_000
/** A live suggestion stays small: it is a spoken line, and the prompt is re-sent on every utterance. */
export const SUGGEST_BRAIN_BUDGET_CHARS = 4_000
/** A live suggestion never waits longer than this for the brain, measured from the start of the lookup. */
export const SUGGEST_BRAIN_WAIT_MS = 200
/** Same transcript window the suggest prompt itself carries (llm/shared.ts), so a long meeting stays cheap to scan. */
const SUGGEST_LOOKUP_TAIL_CHARS = 6_000
/** Long-standing cap on the entity-line body of the local block (brain/context.ts). */
const LOCAL_BODY_CAP_CHARS = 5_000
/** Room for the guard sentence and its fence around the body in the local block. */
const GUARD_OVERHEAD_CHARS = 400

export interface AskBrainPolicy {
  /** Whether this kind of request consults the brain at all. */
  lookup: boolean
  budgetChars: number
  /** Hard wait cap in ms; undefined leaves the provider-dependent rule in `contextWaitCapMs`. */
  waitCapMs?: number
}

/** Every ask mode (answer incl. fact-check, vision, live suggest) looks; recap, summary and background jobs do not. */
export function askBrainPolicy(mode: string): AskBrainPolicy {
  if (mode === 'suggest')
    return { lookup: true, budgetChars: SUGGEST_BRAIN_BUDGET_CHARS, waitCapMs: SUGGEST_BRAIN_WAIT_MS }
  if (mode === 'answer' || mode === 'vision') return { lookup: true, budgetChars: ASK_BRAIN_BUDGET_CHARS }
  return { lookup: false, budgetChars: 0 }
}

/** Cap on the local block's entity-line body so the guarded block fits `budgetChars`. */
export function brainBodyCap(budgetChars: number | undefined): number {
  if (budgetChars === undefined) return LOCAL_BODY_CAP_CHARS
  return Math.max(0, Math.min(LOCAL_BODY_CAP_CHARS, budgetChars - GUARD_OVERHEAD_CHARS))
}

/** The text the entity match runs over. A live suggestion reads only the transcript tail. */
export function askBrainLookupText(req: { mode: string; prompt: string; transcript?: string }): string {
  const transcript = req.transcript ?? ''
  const used = req.mode === 'suggest' ? transcript.slice(-SUGGEST_LOOKUP_TAIL_CHARS) : transcript
  return `${req.prompt}\n${used}`
}

/** Passes a race result through; when a live suggestion hit its cap (undefined) logs one content-free debug line. */
export function noteBrainCapMiss<T>(mode: string, result: T | undefined, log: (line: string) => void): T | undefined {
  if (result === undefined && mode === 'suggest') log('[brain] suggest lookup passed its wait cap; sent without it')
  return result
}
