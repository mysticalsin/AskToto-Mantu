/**
 * instant-answer.ts: exact arithmetic answered locally, with no model call.
 *
 * Plain arithmetic ("5 times 32", "17% of 230", "(12+8)*3", "combien font 7 fois 8") has one exact answer, so a model
 * round trip is pure latency. `instantAnswer` parses the whole prompt with a small recursive-descent parser (no eval,
 * no Function) and returns the result, or null the moment anything is left over, unknown or out of range: then the
 * model answers exactly as before. It never guesses.
 */

export interface InstantAnswerInput {
  prompt: string
  mode: string
  depth?: string
  inputOrigin?: string
  hasAttachments?: boolean
  hasScreenContext?: boolean
}

const MAX_PROMPT_CHARS = 200
const MAX_RESULT = 1e15
// A non-integer this large cannot be shown exactly in 15 significant digits, so the model answers it.
const MAX_FRACTION_RESULT = 1e9

// Private-use placeholders for the word forms that are not a plain operator character.
const PERCENT_OF = '\u0001'
const SQRT = '\u0002'
const SQUARED = '\u0003'
const CUBED = '\u0004'

const NOT_LETTER_BEFORE = '(?<![\\p{L}\\p{N}])'
const NOT_LETTER_AFTER = '(?![\\p{L}\\p{N}])'
const word = (pattern: string, replacement: string): [RegExp, string] => [
  new RegExp(`${NOT_LETTER_BEFORE}(?:${pattern})${NOT_LETTER_AFTER}`, 'gu'),
  ` ${replacement} `
]

// Order matters: multi-word forms first so their parts are not read as separate words.
const WORD_FORMS: ReadonlyArray<[RegExp, string]> = [
  [new RegExp(`\\s*%\\s*(?:of|de)${NOT_LETTER_AFTER}`, 'gu'), ` ${PERCENT_OF} `],
  word('(?:per ?cent|percent|pour ?cent)\\s+(?:of|de)', PERCENT_OF),
  word('square root of|racine carr[ée]e de|sqrt(?:\\s+of)?', SQRT),
  word('to the power of', '^'),
  word('multiplied by|multipli[ée] par', '*'),
  word('divided by|divis[ée] par', '/'),
  word('squared', SQUARED),
  word('cubed', CUBED),
  word('plus', '+'),
  word('minus|moins', '-'),
  word('times|fois', '*'),
  word('over', '/'),
  [/(?<=\s)x(?=\s)/gu, '*']
]

const LEADING_WRAPPER =
  /^(?:please|what is|what's|whats|how much is|calculate|compute|combien font|combien fait|calcule|c'est combien)(?![\p{L}\p{N}])\s*/u
const TRAILING_WRAPPER = /(?:\s+please|[\s?=.]+)$/u

function normalize(prompt: string): string {
  let text = prompt.toLowerCase().replace(/[’‘]/g, "'").replace(/−/g, '-').trim()
  for (let i = 0; i < 6; i++) {
    const next = text.replace(LEADING_WRAPPER, '').replace(TRAILING_WRAPPER, '').trim()
    if (next === text) break
    text = next
  }
  return text
}

// French wording, matched before the word forms are rewritten: it makes "1.500" read as a grouped 1500.
const FRENCH_WORDING =
  /(?<![\p{L}\p{N}])(?:combien|calcule|c'est combien|moins|fois|multipli[ée] par|divis[ée] par|pour ?cent|racine)(?![\p{L}\p{N}])/u
const DOT_GROUP = /\d\.\d{3}(?!\d)/u
// A single comma group ("1,500") is a decimal comma in French, so it is never read as thousands.
const SINGLE_COMMA_GROUP = /^\d{1,3},\d{3}$/u

// An unspaced run like 10/12/2024 or 514-555-1234 is a date or a number, not a chain of operations.
const LOOKS_LIKE_DATE_OR_PHONE = /\d([-/.])\d+\1\d/u

const TOKEN = /\s+|(\d{1,3}(?:,\d{3})+(?![\d,])(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)|([+\-*/^()×÷\u0001\u0002\u0003\u0004])/uy

type Token = { kind: 'num'; value: number } | { kind: 'sym'; value: string }

function tokenize(text: string): Token[] | null {
  const tokens: Token[] = []
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text)
    if (!match) return null
    if (match[1] !== undefined) {
      if (SINGLE_COMMA_GROUP.test(match[1])) return null
      tokens.push({ kind: 'num', value: Number(match[1].replace(/,/g, '')) })
    } else if (match[2] !== undefined) {
      const symbol = match[2] === '×' ? '*' : match[2] === '÷' ? '/' : match[2]
      tokens.push({ kind: 'sym', value: symbol })
    }
  }
  return tokens
}

class Unparsed extends Error {}

/** Parses and evaluates the token stream. `operations` counts real operations so a lone number is not an answer. */
function evaluate(tokens: Token[]): { value: number; operations: number } {
  let at = 0
  let operations = 0
  const fail = (): never => {
    throw new Unparsed()
  }
  // An intermediate beyond the exact-integer range may already be rounded, even if the final result looks fine.
  const exact = (value: number): number => {
    if (Math.abs(value) > Number.MAX_SAFE_INTEGER) fail()
    return value
  }
  const peekSym = (): string | undefined => {
    const token = tokens[at]
    return token && token.kind === 'sym' ? token.value : undefined
  }

  const expression = (): number => {
    let left = term()
    for (let op = peekSym(); op === '+' || op === '-'; op = peekSym()) {
      at++
      operations++
      const right = term()
      left = exact(op === '+' ? left + right : left - right)
    }
    return left
  }

  const term = (): number => {
    let left = unary()
    for (let op = peekSym(); op === '*' || op === '/' || op === PERCENT_OF; op = peekSym()) {
      at++
      operations++
      const right = unary()
      if (op === '*') left = exact(left * right)
      else if (op === '/') left = exact(left / right)
      else left = exact((left / 100) * right)
    }
    return left
  }

  const unary = (): number => {
    const op = peekSym()
    if (op === '-' || op === '+') {
      at++
      const value = unary()
      return op === '-' ? -value : value
    }
    return power()
  }

  const power = (): number => {
    const base = postfix()
    if (peekSym() !== '^') return base
    at++
    operations++
    return exact(base ** unary())
  }

  const postfix = (): number => {
    let value = atom()
    for (let op = peekSym(); op === SQUARED || op === CUBED; op = peekSym()) {
      at++
      operations++
      value = exact(value ** (op === SQUARED ? 2 : 3))
    }
    return value
  }

  const atom = (): number => {
    const token = tokens[at]
    if (!token) return fail()
    if (token.kind === 'num') {
      at++
      return exact(token.value)
    }
    if (token.value === '(') {
      at++
      const value = expression()
      if (peekSym() !== ')') return fail()
      at++
      return value
    }
    if (token.value === SQRT) {
      at++
      operations++
      const next = tokens[at]
      const parenthesised = next?.kind === 'sym' && next.value === '('
      const root = Math.sqrt(atom())
      // "square root of 16 plus 9" is ambiguous in speech: only a parenthesised operand may be followed on.
      const after = peekSym()
      if (!parenthesised && after !== undefined && after !== ')') return fail()
      return root
    }
    return fail()
  }

  const value = expression()
  if (at !== tokens.length) fail()
  return { value, operations }
}

/** Exact integers stay as plain digits; other results round to 15 significant digits (clears float noise such as
 *  0.1 + 0.2) with trailing zeros trimmed. A non-integer too large for that precision is left to the model. */
function format(value: number): string | null {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_RESULT) return null
  if (!Number.isInteger(value) && Math.abs(value) >= MAX_FRACTION_RESULT) return null
  const rounded = Number.isInteger(value) ? value : Number.parseFloat(value.toPrecision(15))
  if (!Number.isFinite(rounded) || Math.abs(rounded) > MAX_RESULT) return null
  const text = String(rounded)
  return text.includes('e') ? null : text
}

export function instantAnswer(input: InstantAnswerInput): string | null {
  if (input.mode !== 'answer' || input.depth !== undefined) return null
  if (input.inputOrigin !== 'user-typed' || input.hasAttachments || input.hasScreenContext) return null
  if (input.prompt.length > MAX_PROMPT_CHARS) return null

  let text = normalize(input.prompt)
  if (!text || LOOKS_LIKE_DATE_OR_PHONE.test(text)) return null
  if (FRENCH_WORDING.test(text) && DOT_GROUP.test(text)) return null
  for (const [pattern, replacement] of WORD_FORMS) text = text.replace(pattern, replacement)

  const tokens = tokenize(text)
  if (!tokens || tokens.length === 0) return null
  try {
    const { value, operations } = evaluate(tokens)
    return operations > 0 ? format(value) : null
  } catch (err) {
    if (err instanceof Unparsed || err instanceof RangeError) return null
    throw err
  }
}
