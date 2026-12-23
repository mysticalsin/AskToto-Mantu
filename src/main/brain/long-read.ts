/**
 * Reading a long meeting in one large request, without ever losing part of it: a reply cut at its limit is a
 * failure, a large text only reaches providers that hold it, and a large read that fails is redone in small windows.
 */
import { mainLog } from '../logger'
import type { StreamCompletion } from '../llm/shared'
import { extractionWindowSize, WINDOW_SIZE } from './extraction-normalization'
import type { IntelligencePassCandidate } from './intelligence-pass-route'
import { assertLocalWindowsFit, ExtractionDoesNotFitError, isContextOverflow } from './local-extraction-fit'

/** What the providers that report it call a reply stopped by its output or context limit. CLI providers report
 *  nothing; their cut replies fail to parse instead. */
const CUT_REASONS = /^(length|max_tokens|max_output_tokens|model_context_window_exceeded)$/i

export const CUT_REPLY = 'The AI reply was cut at its output limit.'

export const replyWasCut = (c?: StreamCompletion): boolean =>
  c?.status === 'incomplete' && CUT_REASONS.test(c.reason ?? '')

/** Room for the lines a request wraps around its window. */
const WRAPPER_CHARS = 2000

/** A text beyond the small window goes only to the candidates known to hold it. */
export function ableToRead(candidates: IntelligencePassCandidate[], chars: number): IntelligencePassCandidate[] {
  if (chars <= WINDOW_SIZE + WRAPPER_CHARS) return candidates
  const able = candidates.filter((c) => extractionWindowSize(c).size > WINDOW_SIZE)
  // None is large only when one transcript line outgrows a small window: that text has no smaller form.
  return able.length ? able : candidates
}

/** Read every window in order. A large read that fails for any reason but a cancel is redone in small windows. */
export async function readMeeting<T>(
  fit: { size: number; local: boolean },
  transcriptChars: number,
  prepare: (size: number) => string[],
  readWindow: (window: string) => Promise<T>
): Promise<{ windows: string[]; results: T[] }> {
  const readAll = async (size: number): Promise<{ windows: string[]; results: T[] }> => {
    const windows = prepare(size)
    if (fit.local) assertLocalWindowsFit(size, windows)
    // Sequential: EXTRACT_CONCURRENCY governs how many files extract at once, never the windows of one file.
    const results: T[] = []
    for (const w of windows) {
      try {
        results.push(await readWindow(w))
      } catch (e) {
        // The estimate fitted the slot but the tokenizer did not (dense non-Latin text): same outcome as a
        // meeting that never fitted. Overflow on a cloud-sized window stays an ordinary, backed-off failure.
        if (fit.local && isContextOverflow(e)) throw new ExtractionDoesNotFitError()
        throw e
      }
    }
    return { windows, results }
  }

  try {
    return await readAll(fit.size)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (fit.size <= WINDOW_SIZE || transcriptChars <= WINDOW_SIZE || /\babort(ed)?\b/i.test(message)) throw e
    mainLog.warn('[brain] large read failed, reading again in small windows:', message)
    return readAll(WINDOW_SIZE)
  }
}
