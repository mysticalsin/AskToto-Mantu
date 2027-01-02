/**
 * answer-first.ts — every typed/screen answer leads with THE ANSWER.
 *
 * Two halves, both required:
 *   1. ANSWER_FIRST_RAIL, appended to the system prompt on answer/vision (see personas.ts).
 *   2. stripLeadingFiller / AnswerFirstFilter, applied to the streamed output so a model that
 *      ignores the rail still cannot open with "Sure" / "Let's" / a restatement of the question.
 *
 * Live suggest, recap, summary, and fact-check keep their own contracts and do not use this rail
 * or this filter. Pure module: no I/O, safe to unit-test.
 */

/** Appended after GROUNDING_RAIL on typed and screen asks. No em dash. */
export const ANSWER_FIRST_RAIL = `

ANSWER FIRST:
- The first sentence is the answer. A number, a name, a yes or no, the next line to say.
- Never open with Sure, Of course, Certainly, Absolutely, Great question, Happy to, Let me, or Let's.
- Never restate the question ("you asked").
- No greeting or sign-off. Stop once answered.

FORMAT:
- Write the format the user asks for, even in a terse register. A table is a real markdown table: a header row, then a |---|---| separator row, then one row per line. "2x3" means 2 rows by 3 columns, header row included. Lists use - or 1. Math is plain text (x²), never LaTeX.
- Obey an explicit length or shape ("in 2 sentences", "3 bullets") exactly.
- Code always goes in a fenced block with a language tag, and only the code goes inside it. Any explanation goes after the fence, outside it.
- Code is complete and runnable, with no "..." elisions unless asked. One line names any import or version it needs.
- Earlier turns of this chat may appear above the question as User: and Assistant: lines. A follow-up such as "shorter", "again" or "in French" applies to the last Assistant answer: redo that answer, never ask what to change.
- Reply in the language the user writes in.`

/**
 * Leading filler the post-filter strips. An opener is removed only when punctuation shows that it is a clause of
 * its own ("Absolutely not" and "Here's why" are answers) and only when something is left after it.
 */
const POLITE = [
  'sure thing',
  'sure',
  'of course',
  'certainly',
  'absolutely',
  'great question',
  "that's a great question",
  'that is a great question',
  'happy to help',
  "i'd be happy to help",
  'i would be happy to help'
]
const LEAD_IN = [
  "here's the answer",
  'here is the answer',
  "here's",
  'here is',
  'the answer is',
  'you asked',
  'regarding your question',
  'as requested'
]
/** A sentence that announces an answer. Only verbs about answering: "Let me check with the team" is an answer. */
const ANNOUNCE_VERBS = [
  'explain',
  'break',
  'walk',
  'think',
  'look',
  'see',
  'start',
  'dive',
  'take a look',
  'unpack',
  'answer',
  'go through'
]
const ANNOUNCE = ANNOUNCE_VERBS.flatMap((v) => [`let me ${v}`, `let's ${v}`])

const POLITE_OPENER = new RegExp(`^(?:${POLITE.join('|')})[ \\t]*(?:[,:!]|\\.(?!\\w)|\\n)\\s*`, 'i')
const LEAD_IN_OPENER = new RegExp(`^(?:${LEAD_IN.join('|')})[ \\t]*(?:[,:]|\\.(?!\\w))\\s*`, 'i')
const ANNOUNCE_START = new RegExp(`^(?:${ANNOUNCE.join('|')})\\b`, 'i')
const ANNOUNCE_OPENER = new RegExp(`^(?:${ANNOUNCE.join('|')})\\b[^\\n]*?(?:[.!](?=\\s)|(?=\\n))\\s*`, 'i')
const OPENERS = [...POLITE, ...LEAD_IN, ...ANNOUNCE]

/** Count words the same way the time-saved note-taking heuristic does (whitespace split). */
export function wordCount(text: string): number {
  const parts = text.trim().split(/\s+/).filter(Boolean)
  return parts.length
}

/**
 * Strip one or more leading filler clauses. Idempotent. Leaves the rest of the text untouched,
 * including a later "sure" that is part of the answer.
 */
export function stripLeadingFiller(text: string, question?: string): string {
  return judgeOpening(text, question, true) ?? text
}

/**
 * If the model echoed the question as its first sentence, drop that sentence.
 * Comparison is case-insensitive and ignores punctuation.
 */
export function stripRestatedQuestion(text: string, question: string): string {
  return dropEcho(text, question, true) ?? text
}

/**
 * The answer without its filler opener and echo. With `complete` false the text is only the start of a stream, and
 * null means "more text could change the verdict": nothing is removed on the strength of half a sentence.
 */
function judgeOpening(text: string, question: string | undefined, complete: boolean): string | null {
  // Drop a leading BOM / zero-width that some local models emit before the first word.
  let out = text.replace(/^[\uFEFF\u200B\u200C\u200D]+/, '')
  for (let i = 0; i < 4; i++) {
    if (!complete && couldBecomeOpener(out)) return null
    const match = POLITE_OPENER.exec(out) ?? LEAD_IN_OPENER.exec(out) ?? ANNOUNCE_OPENER.exec(out)
    if (!match) break
    const rest = out.slice(match[0].length)
    // An opener with nothing after it is the whole answer ("Sure."), so it stays.
    if (!rest.trim()) {
      if (!complete) return null
      break
    }
    out = rest
  }
  out = out.replace(/^(?:\n\s*)+/, '')
  return question?.trim() ? dropEcho(out, question, complete) : out
}

function couldBecomeOpener(text: string): boolean {
  const lower = text.toLowerCase()
  // Still typing the opener, or typed it and no punctuation yet.
  if (OPENERS.some((o) => o.startsWith(lower) || (lower.startsWith(o) && /^[ \t]*$/.test(lower.slice(o.length)))))
    return true
  // An announcing sentence is only filler as a whole, so wait for its end.
  return ANNOUNCE_START.test(lower) && !/[.!?](?=\s)|\n/.test(lower)
}

/**
 * An echo is a first sentence that says exactly the question, nothing less and nothing more. Looser tests removed
 * answers that reuse the words of the question ("Oui, le contrat est signé."). Showing an echo is a blemish,
 * losing words of the answer is a fault.
 */
function dropEcho(text: string, question: string, complete: boolean): string | null {
  const q = normalizeForEcho(question)
  if (q.length < 8) return text
  // Code, a table or a list is never a restated question, whatever words it shares with it: the fence
  // "```python" normalizes to "python", part of "Show a Python function...", and dropping it
  // turned the code into prose and the prose after the closing fence into a code block.
  if (/^\s*(?:`|~~~|\||[-*+]\s|\d+[.)]\s|#)/.test(text)) return text
  const match = /^([^\n]*?[.!?]+)(?=\s)\s*|^([^\n]*)\n\s*/.exec(text)
  if (!match) {
    const soFar = normalizeForEcho(text)
    if (complete) return soFar === q ? '' : text
    return q.startsWith(soFar) ? null : text
  }
  if (normalizeForEcho(match[1] ?? match[2] ?? '') !== q) return text
  const rest = text.slice(match[0].length)
  return rest || complete ? rest : null
}

function normalizeForEcho(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Streaming wrapper: hold the leading bytes until we can decide they are (or are not) filler,
 * then pass the rest through. A model that answers "68" in one token is flushed immediately.
 */
export class AnswerFirstFilter {
  private buffer = ''
  private released = false
  private readonly question?: string

  constructor(question?: string) {
    this.question = question
  }

  push(delta: string): string {
    if (!delta) return ''
    if (this.released) return delta
    this.buffer += delta
    // Need a word boundary or punctuation before we can judge an opener.
    if (!/[\n.!?]|.{24}/.test(this.buffer)) return ''
    const cleaned = judgeOpening(this.buffer, this.question, false)
    if (cleaned === null) return ''
    this.buffer = ''
    this.released = true
    return cleaned
  }

  flush(): string {
    if (this.released) return ''
    const cleaned = stripLeadingFiller(this.buffer, this.question)
    this.buffer = ''
    this.released = true
    return cleaned
  }
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  fifteen: 15,
  twenty: 20
}
const MAX_LENGTH_COUNT = 50
const LENGTH_COUNTS = `\\d{1,5}|${Object.keys(NUMBER_WORDS).join('|')}`
const LENGTH_CEILINGS = 'no more than|at most|up to|max(?:imum)?(?: of)?|under|within|fewer than|less than'
// "in 2 sentences", "a 2-sentence summary", "3 bullets", "under 25 words", "no more than 5 sentences".
const LENGTH_ASK = new RegExp(
  `\\b(?:(${LENGTH_CEILINGS}) +)?(${LENGTH_COUNTS})[ -](sentences?|words?|bullets?(?:[ -]points?)?)\\b`,
  'i'
)

/**
 * The explicit length the person asked for ("in 2 sentences", "3 bullets", "under 25 words"), as one instruction line
 * for the system prompt, or '' when the question names none. The generic rail line alone was ignored by models; a
 * concrete count placed last is not. Only sentence, word and bullet units count, so "2 databases" never matches, and an
 * absurd count is not instructed. Never echoes the question.
 */
export function answerLengthInstruction(question: string): string {
  const match = question ? LENGTH_ASK.exec(question) : null
  if (!match) return ''
  const [, ceiling, rawCount, rawUnit] = match
  const n = /^\d+$/.test(rawCount!) ? Number(rawCount) : NUMBER_WORDS[rawCount!.toLowerCase()]
  if (!n || n > MAX_LENGTH_COUNT) return ''
  const head = rawUnit!.toLowerCase()
  const unit = head.startsWith('sentence') ? 'sentence' : head.startsWith('word') ? 'word' : 'bullet'
  const counted = `${n} ${n === 1 ? unit : `${unit}s`}`
  const bound = ceiling ? 'at most' : 'exactly'
  const shape = unit === 'bullet' ? ' Each bullet is one line starting with "- ", with no text before or after.' : ''
  const ask = `The user asked for ${bound} ${counted}. Reply with ${bound} ${counted}.`
  return `LENGTH: ${ask}${shape} No preamble, no closing line.`
}
