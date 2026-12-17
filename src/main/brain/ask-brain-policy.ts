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
/**
 * Re-proving an already-found slice at send time (and on a provider retry) may add at most this much to a live
 * suggestion beyond its 200 ms lookup wait, so a valid slice is not dropped because the lookup used the budget up.
 */
export const SUGGEST_BRAIN_REPROOF_MS = 50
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

/** Delay for the dispatch-time wait: what is left of `maxWaitMs`, floored for a live suggestion (see above). */
export function dispatchWaitMs(mode: string | undefined, maxWaitMs: number, elapsedMs = 0): number {
  const left = maxWaitMs - elapsedMs
  return mode === 'suggest' ? Math.max(left, SUGGEST_BRAIN_REPROOF_MS) : left
}

/** Cut `body` to at most `cap` chars at the last line break, so a fact is never left without its citation. */
export function clipAtLine(body: string, cap: number): string {
  if (body.length <= cap) return body
  const cut = body.lastIndexOf('\n', cap)
  return body.slice(0, cut > 0 ? cut : cap)
}

let suggestLookupRunning = false

/**
 * Runs one ask's brain lookup under its wait cap. No source proof happens here: a ready envelope is re-proved
 * (records and sources) at every provider dispatch, and a failed proof there omits the context like an unavailable one.
 * Live suggestions are single-flight: while a previous suggest lookup is still running (a late one keeps going after
 * its cap) the next one is skipped and resolves undefined, so utterances never pile lookups up on a slow machine.
 * `build` gets `live()`, false once the wait is over, so a late result cannot mark the ask as brain-matched.
 * Resolves undefined on a skip or a cap; a cap on a suggest logs one content-free debug line.
 */
export async function askBrainLookup<T>(
  o: {
    mode: string
    wait: number | undefined
    race: <R>(work: Promise<R>, capMs: number | undefined) => Promise<R | undefined>
    log: (line: string) => void
  },
  build: (live: () => boolean) => Promise<T>
): Promise<T | undefined> {
  const single = o.mode === 'suggest'
  if (single && suggestLookupRunning) return undefined
  let over = false
  const work = build(() => !over)
  if (single) {
    suggestLookupRunning = true
    const release = (): void => {
      suggestLookupRunning = false
    }
    work.then(release, release)
  }
  try {
    const result = await o.race(work, o.wait)
    if (result === undefined) {
      over = true
      if (single) o.log('[brain] suggest lookup passed its wait cap; sent without it')
    }
    return result
  } catch (err) {
    over = true
    throw err
  }
}
