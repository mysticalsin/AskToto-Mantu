/**
 * Recognise transcript lines that carry no real speech — ASR artifacts that should never reach the
 * displayed or saved transcript. Two families:
 *   1. Phantom phrases the model hallucinates on silence ("you", "thanks for watching", "bye"…).
 *   2. Caption-style sound events emitted for non-speech audio: a whole line wrapped in brackets or
 *      parentheses ("[BELL RINGS]", "[MUSIC]", "[BLANK_AUDIO]", "(applause)") or a musical-note run ("♪♪♪").
 *
 * Match only when the ENTIRE line is one of these — never a substring — so genuine speech that merely
 * contains a parenthetical ("he said (loudly) hi") is preserved. Shared by the live capture path
 * (drops the line before it enters state, so it is never saved) and the recap view (cleans lines that
 * were saved by older builds before this filter existed).
 */
const PHANTOM = new Set(['you', 'thank you', 'thanks for watching', 'thanks', 'bye', 'okay', 'ok'])

// Whole-line bracketed/parenthesised caption or sound between asterisks, only punctuation ("..."), or a line that is
// only musical-note glyphs / starts with one.
const CAPTION = /^[[(].*[\])]$|^\*[^*]+\*$|^\p{P}+$|^♪+.*$/u

export function isNonSpeechLine(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '') return true
  if (CAPTION.test(trimmed)) return true
  // Strip a trailing period (and whitespace) before matching the phantom set — but NOT a trailing "?"
  // or "!". A hallucinated phantom is flat filler the model tacks onto silence ("Thank you.", "okay.")
  // and is never spoken with real intonation, whereas a genuine short reaction from the other side
  // ("Ok?", "Bye?", "Okay!") keeps that punctuation. Leaving "?"/"!" in place means those real
  // utterances no longer normalize down to a bare PHANTOM entry, so they pass through as real speech.
  const norm = trimmed.toLowerCase().replace(/[.\s]+$/g, '')
  return PHANTOM.has(norm)
}

// Repetition-loop guards. Whisper decodes each ≤6s live window padded to its fixed 30s context; on
// noisy or low-information audio (loopback bleed, music, a language the compact model struggles with)
// the decoder can fall into a loop and emit the same phrase over and over — both INSIDE one decoded
// line and ACROSS consecutive windows. Real speech almost never repeats the exact same normalized word
// run 3+ times back-to-back, so collapsing/limiting at that threshold loses nothing genuine.

const REPEAT_MIN = 3 // 3+ consecutive identical runs = a decoder loop, not speech
const REPEAT_MAX_UNIT_WORDS = 12 // longest phrase unit worth scanning for (loops are short phrases)

/** True when the `unit`-word run at `at` equals the one at `from` (both indices into `norm`). */
function sameRun(norm: string[], from: number, at: number, unit: number): boolean {
  for (let j = 0; j < unit; j++) if (norm[from + j] !== norm[at + j]) return false
  return true
}

/**
 * Collapse a phrase the decoder looped INSIDE one line ("vamos ver vamos ver vamos ver…" → "vamos ver
 * vamos ver"). Word-level: any 1..REPEAT_MAX_UNIT_WORDS-word unit repeated REPEAT_MIN+ times
 * consecutively is collapsed to two occurrences — two, not one, so genuine emphasis ("no, no") survives.
 * Comparison ignores case and trailing punctuation; the kept words stay verbatim.
 */
export function collapseRepeatedPhrase(text: string): string {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length < REPEAT_MIN) return text
  const norm = words.map((w) => w.toLowerCase().replace(/[.,!?…]+$/g, ''))
  for (let unit = 1; unit <= Math.min(REPEAT_MAX_UNIT_WORDS, Math.floor(words.length / REPEAT_MIN)); unit++) {
    for (let i = 0; i + unit * REPEAT_MIN <= words.length; i++) {
      let repeats = 1
      while (i + (repeats + 1) * unit <= words.length && sameRun(norm, i, i + repeats * unit, unit)) repeats++
      if (repeats >= REPEAT_MIN) {
        const collapsed = [...words.slice(0, i + unit * 2), ...words.slice(i + repeats * unit)].join(' ')
        return collapseRepeatedPhrase(collapsed) // catch a second, different loop later in the line
      }
    }
  }
  return text
}

/**
 * Normalized identity key for the cross-line half of the guard: the live path counts consecutive
 * committed lines with the same key (same speaker) and stops appending after two, so a looping decoder
 * returning the identical line for window after window can't fill the transcript with dozens of copies.
 */
export function repeatKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,!?…\s]+$/g, '')
}

const PHANTOM_WINDOW = new Set(['hm', 'hmm', 'uh', 'um', 'ah', 'er', 'huh', 'having', 's'])

function wordTokens(text: string): string[] {
  return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)].map((match) => match[0])
}

function foldWord(word: string): string {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

/** A careful window that is only a tail-pad hallucination. A real one-word answer stays. */
export function isPhantomWindow(text: string): boolean {
  const tokens = wordTokens(text.trim())
  if (tokens.length !== 1) return false
  return PHANTOM_WINDOW.has(foldWord(tokens[0]))
}

function isCapitalToken(word: string): boolean {
  const ch = word[0]
  return ch !== undefined && ch !== ch.toLowerCase() && ch === ch.toUpperCase()
}

/**
 * A longer next window loses at most one leading word, and only when that word repeats the end
 * of `previous`, is lowercase, and has at least four letters ("finir en premier" → "en premier").
 * A capitalized word that opens a longer window stays. A prefix of two or more words stays.
 * A one-word capitalized echo ("fin" then "Fin.") is removed. A window that is only the repeated
 * word ("word" then "word") stays, so each split window still counts.
 * Returns an empty string when the next window was only that echo.
 */
export function dropRepeatedBoundary(previous: string, next: string): string {
  const prev = wordTokens(previous)
  const nextWords = wordTokens(next)
  if (prev.length === 0 || nextWords.length === 0) return next
  const prevWord = prev[prev.length - 1]
  const nextWord = nextWords[0]
  if (!prevWord || !nextWord) return next
  if (foldWord(prevWord) !== foldWord(nextWord)) return next
  const capitalEcho = nextWords.length === 1 && isCapitalToken(nextWord) && !isCapitalToken(prevWord)
  if (capitalEcho) return ''
  if (nextWords.length === 1 || isCapitalToken(nextWord) || foldWord(nextWord).length < 4) return next
  const match = /[\p{L}\p{N}][\p{L}\p{N}'’]*/u.exec(next)
  if (match?.index === undefined) return next
  return next
    .slice(match.index + match[0].length)
    .replace(/^[\s,;:.!?-]+/u, '')
    .trim()
}

/** Last sentence mark on an echo. An ellipsis is stored as a period, matching the earlier rule. */
function echoMark(removed: string): string {
  const marks = removed.match(/[.!?…]/gu)
  const mark = marks?.[marks.length - 1]
  if (mark === '…') return '.'
  if (mark === '.' || mark === '!' || mark === '?') return mark
  return ''
}

/**
 * Put the echo's `.` `!` or `?` back when `kept` does not already end with one.
 * A period earlier in the same line does not block that.
 */
export function restoreEchoMark(kept: string, removed: string): string {
  const mark = echoMark(removed)
  const stem = kept.trimEnd()
  if (!mark || /[.!?…]$/u.test(stem)) return kept
  return `${stem}${mark}`
}

/** Drop a capitalized echo of the previous word at the end of a line ("fin Fin."). "no, no" stays. */
export function dropTrailingEcho(text: string): string {
  const tokens = [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)]
  if (tokens.length < 2) return text
  const last = tokens[tokens.length - 1]
  const prev = tokens[tokens.length - 2]
  if (!last || !prev) return text
  if (foldWord(last[0]) !== foldWord(prev[0])) return text
  if (prev[0][0] === prev[0][0]?.toUpperCase()) return text
  if (last[0][0] !== last[0][0]?.toUpperCase()) return text
  const gap = text.slice(prev.index! + prev[0].length, last.index)
  if (/[,:;]/.test(gap)) return text
  const removed = text.slice(last.index ?? 0)
  const stem = text
    .slice(0, last.index)
    .replace(/[\s]+$/u, '')
    .trim()
  return restoreEchoMark(stem, removed)
}
