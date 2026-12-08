/**
 * C2: Timestamp-Anchored Rolling Live Preview Transcript. Pure.
 *
 * Stitches overlapping rolling 6-second ASR preview windows without string-diff flicker:
 * - Groups subword tokens (SentencePiece `\u2581`, BPE leading space, WordPiece `##`) into whole words.
 * - Ignores empty/silence hypotheses so displayed text never flashes blank.
 * - Promotes pending words whose start timestamp precedes `windowStartSec` into `confirmed`
 *   and advances `confirmedThrough`.
 * - Replaces `pending` strictly with words starting at or after `confirmedThrough`.
 * - Enforces a 10% CPU duty cycle (`computeNextPreviewDelayMs`).
 */

/** Initial delay before the first live preview decode (ms). */
export const INITIAL_PREVIEW_DELAY_MS = 1_000
/** Minimum interval between rolling preview decodes (ms). */
export const MIN_PREVIEW_DELAY_MS = 2_000
/** Rolling preview audio window length (6 s at 16 kHz). */
export const PREVIEW_WINDOW_SAMPLES = 96_000
/** Multiplier enforcing <= 10% CPU duty cycle (delay >= 9x decode time). */
export const PREVIEW_DUTY_MULTIPLIER = 9

export interface PreviewToken {
  readonly text: string
  readonly start: number
  readonly end?: number
}

export interface PreviewWord {
  readonly text: string
  readonly start: number
  readonly end: number
}

export interface LivePreviewSnapshot {
  readonly confirmed: string
  readonly confirmedThrough: number
  readonly pending: readonly PreviewWord[]
  readonly text: string
}

const RECOGNIZER_MARKER_RE = /^\[[^\]]+\]$|^<\|[^|]+\|>$/
const ATTACH_SUFFIX_RE = /^(?:[.,!?;:)\]}]+|'(?:s|t|re|ve|ll|d|m)|’(?:s|t|re|ve|ll|d|m))$/i

/**
 * Computes the next rolling preview scheduling delay enforcing a 10% CPU duty cycle.
 * Returns at least 2000 ms and at least `Math.round(decodeDurationMs * 9)`.
 */
export function computeNextPreviewDelayMs(decodeDurationMs: number): number {
  const safeMs = Number.isFinite(decodeDurationMs) && decodeDurationMs > 0 ? decodeDurationMs : 0
  return Math.max(MIN_PREVIEW_DELAY_MS, Math.round(safeMs * PREVIEW_DUTY_MULTIPLIER))
}

/**
 * Groups subword tokens into whole words while preserving audio start/end timestamps.
 * Supports SentencePiece (`\u2581`), BPE leading spaces, WordPiece (`##`), and pre-split words.
 */
export function groupSubwordTokens(tokens: readonly PreviewToken[]): PreviewWord[] {
  if (tokens.length === 0) return []

  let hasLeadingBoundary = false
  let hasWordPiece = false
  for (const tok of tokens) {
    if (tok.text.startsWith(' ') || tok.text.startsWith('\u2581')) hasLeadingBoundary = true
    if (tok.text.startsWith('##')) hasWordPiece = true
  }

  const words: Array<{ text: string; start: number; end: number }> = []

  for (const raw of tokens) {
    if (!Number.isFinite(raw.start)) continue
    const start = Math.max(0, raw.start)
    const end = raw.end !== undefined && Number.isFinite(raw.end) ? Math.max(start, raw.end) : start
    const rawText = raw.text
    const trimmed = rawText.replace(/^[\s\u2581]+/, '').trim()
    if (!trimmed || RECOGNIZER_MARKER_RE.test(trimmed)) continue

    const isWordPieceContinuation = hasWordPiece && trimmed.startsWith('##')
    const piece = isWordPieceContinuation ? trimmed.slice(2) : trimmed
    if (!piece) continue

    const explicitNewWord = rawText.startsWith(' ') || rawText.startsWith('\u2581')
    const attachesAsPunct = ATTACH_SUFFIX_RE.test(piece)

    let appendToPrevious = false
    if (words.length > 0) {
      if (attachesAsPunct) {
        appendToPrevious = true
      } else if (hasLeadingBoundary) {
        appendToPrevious = !explicitNewWord
      } else if (hasWordPiece) {
        appendToPrevious = isWordPieceContinuation
      }
    }

    if (appendToPrevious) {
      const prev = words[words.length - 1] as { text: string; start: number; end: number }
      prev.text += piece
      prev.end = Math.max(prev.end, end)
    } else {
      words.push({ text: piece, start, end })
    }
  }

  return words
}

function joinSegments(confirmed: string, pending: readonly PreviewWord[]): string {
  const pendingText = pending.map((w) => w.text).join(' ')
  if (!confirmed) return pendingText
  if (!pendingText) return confirmed
  return `${confirmed} ${pendingText}`
}

export class LivePreviewTranscript {
  #confirmed = ''
  #confirmedThrough = 0
  #pending: PreviewWord[] = []

  get confirmed(): string {
    return this.#confirmed
  }

  get confirmedThrough(): number {
    return this.#confirmedThrough
  }

  get pending(): readonly PreviewWord[] {
    return this.#pending
  }

  get text(): string {
    return joinSegments(this.#confirmed, this.#pending)
  }

  snapshot(): LivePreviewSnapshot {
    return {
      confirmed: this.#confirmed,
      confirmedThrough: this.#confirmedThrough,
      pending: [...this.#pending],
      text: this.text
    }
  }

  reset(): void {
    this.#confirmed = ''
    this.#confirmedThrough = 0
    this.#pending = []
  }

  /**
   * Ingests a rolling window hypothesis anchored at `windowStartSec` (audio seconds).
   * Empty or silence-only hypotheses are ignored so existing displayed text is never wiped.
   */
  update(windowStartSec: number, tokens: readonly PreviewToken[]): LivePreviewSnapshot {
    const safeWindowStart = Number.isFinite(windowStartSec) && windowStartSec > 0 ? windowStartSec : 0
    const newWords = groupSubwordTokens(tokens)
    if (newWords.length === 0) {
      return this.snapshot()
    }

    let promotedEnd = this.#confirmedThrough
    const promotedTexts: string[] = []
    for (const word of this.#pending) {
      if (word.start < safeWindowStart) {
        promotedTexts.push(word.text)
        promotedEnd = Math.max(promotedEnd, word.end, word.start)
      }
    }

    if (promotedTexts.length > 0) {
      const chunk = promotedTexts.join(' ')
      this.#confirmed = this.#confirmed ? `${this.#confirmed} ${chunk}` : chunk
      this.#confirmedThrough = Math.max(this.#confirmedThrough, promotedEnd, safeWindowStart)
    }

    this.#pending = newWords.filter((word) => word.start >= this.#confirmedThrough)
    return this.snapshot()
  }

  /** Promotes any remaining pending words into `confirmed` and returns the full preview text. */
  finalize(): string {
    if (this.#pending.length > 0) {
      const tail = this.#pending.map((w) => w.text).join(' ')
      this.#confirmed = this.#confirmed ? `${this.#confirmed} ${tail}` : tail
      const last = this.#pending[this.#pending.length - 1] as PreviewWord
      this.#confirmedThrough = Math.max(this.#confirmedThrough, last.end, last.start)
      this.#pending = []
    }
    return this.#confirmed
  }
}
