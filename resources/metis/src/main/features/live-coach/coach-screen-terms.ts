/**
 * Screen terms for the coach's on-device Brain lookup.
 *
 * During a consented coach check, a few words from the last minute of on-device screen text are appended to the
 * local Brain query as lower-weight OR words, so the owner's own notes about what is on screen rank first. The terms
 * go into the on-device query and nowhere else: not the coach prompt, a connection, company intel, a log or the audit.
 * The ring is read only while coaching is allowed and both the coach and background screen context are on.
 */
import { screenTerms } from '../screen-ocr/screen-terms'

export const COACH_SCREEN_TERMS_MAX = 6
export const COACH_SCREEN_MAX_AGE_MS = 60_000
/** The scan's budget on the coach check. Past it the transcript query goes alone. */
export const COACH_SCREEN_BUDGET_MS = 5
/** Cap the fresh screen text scanned per check so even a full 256 KB ring stays well inside the budget. */
export const COACH_SCREEN_MAX_BYTES = 64 * 1024
const TERM_MAX_CHARS = 24

export interface CoachScreenTermsDeps {
  settings: () => { liveCoach?: boolean; backgroundScreenContext?: boolean }
  coachingAllowed: () => boolean
  /** The background reader's ring, or null when it is not running. Text only, no pixels. */
  recent: () => readonly { text: string; capturedAt: number }[] | null
  /** Wall clock, for the age of a read. */
  now: () => number
  /** Monotonic clock for the budget. Defaults to performance.now. */
  clock?: () => number
}

/** Up to six distinctive screen words, or none. Never throws. */
export function coachScreenTerms(deps: CoachScreenTermsDeps): string[] {
  try {
    if (!deps.coachingAllowed()) return []
    const settings = deps.settings()
    if (settings.liveCoach !== true || settings.backgroundScreenContext !== true) return []
    const clock = deps.clock ?? (() => performance.now())
    const started = clock()
    const snaps = deps.recent()
    if (!Array.isArray(snaps) || snaps.length === 0) return []
    const now = deps.now()
    const bounded: { text: string; capturedAt: number }[] = []
    let bytes = 0
    for (let i = snaps.length - 1; i >= 0 && bytes < COACH_SCREEN_MAX_BYTES; i--) {
      const snap = snaps[i]
      if (!snap || typeof snap.text !== 'string' || typeof snap.capturedAt !== 'number') continue
      if (now - snap.capturedAt > COACH_SCREEN_MAX_AGE_MS) continue
      const remaining = COACH_SCREEN_MAX_BYTES - bytes
      const text = snap.text.length <= remaining ? snap.text : snap.text.slice(0, remaining)
      bytes += text.length
      bounded.push({ text, capturedAt: snap.capturedAt })
    }
    if (bounded.length === 0) return []
    const terms = screenTerms(bounded, now, {
      maxTerms: COACH_SCREEN_TERMS_MAX,
      maxAgeMs: COACH_SCREEN_MAX_AGE_MS
    })
    if (clock() - started >= COACH_SCREEN_BUDGET_MS) return []
    return terms
  } catch {
    return []
  }
}

const words = (text: string): Set<string> =>
  new Set(
    text
      .normalize('NFKC')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
  )

/** The transcript query with the screen terms after it as OR words. Terms it already has are dropped. */
export function withScreenTerms(query: string, terms: readonly string[]): string {
  if (!query.trim() || terms.length === 0) return query
  const have = words(query)
  const extra: string[] = []
  for (const term of terms) {
    if (extra.length >= COACH_SCREEN_TERMS_MAX) break
    if (typeof term !== 'string' || term.length > TERM_MAX_CHARS || !/^[a-z]{3,}$/.test(term)) continue
    if (have.has(term)) continue
    have.add(term)
    extra.push(term)
  }
  return extra.length ? `${query} OR ${extra.join(' OR ')}` : query
}
