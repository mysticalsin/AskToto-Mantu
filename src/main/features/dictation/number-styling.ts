/**
 * V4: Number Fragment Merging, Currency Styling, and Cue-Gated Phone Recomposing. Pure.
 *
 * Applies three deterministic passes:
 *  1. Unit-anchored numeric fragment merge ("120 5 euros" -> "125 euros", "20 5 percent" -> "25 percent",
 *     skipping years 1900..2099).
 *  2. Currency styling for EUR, USD, GBP, and CHF with thousands separators and cents combining,
 *     leaving qualified foreign currencies ("50 Australian dollars") untouched.
 *  3. Cue-gated phone recomposing (10-digit or cue-backed 7-digit), blocked by anti-cues and
 *     currency/percent adjacency.
 */

const UNIT_ANCHOR_SRC =
  '(?:euros?|dollars?|pounds?|francs?|cents?|pence|centimes?|percent|%|km|kg|mg|ml|gb|mb|tb|ms|seconds?|minutes?|hours?|days?|weeks?|months?|years?|meters?|metres?|feet|inches?|miles?|degrees?)'

const FRAGMENT_MERGE_RE = new RegExp(
  `(?<![\\d.,:/\\-])(\\d{2,6})[ \\t]+([1-9]\\d{0,2})(?=[ \\t]+${UNIT_ANCHOR_SRC}(?![\\p{L}\\p{N}]))`,
  'giu'
)

const FOREIGN_DOLLAR_QUALIFIERS =
  '(?:australian|canadian|new\\s+zealand|hong\\s+kong|singapore|taiwan|jamaican|namibian|belize|bahamian|barbadian|bermudian|fijian|guyanese|liberian|solomon|trinidad|zimbabwe)'

const FOREIGN_POUND_QUALIFIERS = '(?:egyptian|lebanese|sudanese|syrian)'
const FOREIGN_FRANC_QUALIFIERS = '(?:cfa|french|belgian|guinean|congo|rwandan|burundian|djiboutian)'

const EURO_RE = /(?<![€$£¥\d.,])(\d+(?:,\d{3})*(?:\.\d+)?|\d+)[ \t]+euros?(?![\p{L}\p{N}])/giu

const DOLLAR_RE = new RegExp(
  `(?<![€$£¥\\d.,])(\\d+(?:,\\d{3})*(?:\\.\\d+)?|\\d+)[ \\t]+(?:(${FOREIGN_DOLLAR_QUALIFIERS})[ \\t]+)?(?:u\\.?s\\.?[ \\t]+)?dollars?(?![\\p{L}\\p{N}])`,
  'giu'
)

const POUND_RE = new RegExp(
  `(?<![€$£¥\\d.,])(\\d+(?:,\\d{3})*(?:\\.\\d+)?|\\d+)[ \\t]+(?:(${FOREIGN_POUND_QUALIFIERS})[ \\t]+)?(?:british[ \\t]+)?pounds?(?:[ \\t]+sterling)?(?![\\p{L}\\p{N}])`,
  'giu'
)

const FRANC_RE = new RegExp(
  `(?<![€$£¥\\d.,])(\\d+(?:,\\d{3})*(?:\\.\\d+)?|\\d+)[ \\t]+(?:(${FOREIGN_FRANC_QUALIFIERS})[ \\t]+)?(?:swiss[ \\t]+)?francs?(?![\\p{L}\\p{N}])`,
  'giu'
)

const WEIGHT_VERB_BEFORE_RE = /\b(?:weigh|weighs|weighed|weighing|lost|gained|lifts?|lifted)\s+$/i
const FOLLOWING_OF_RE = /^[ \t]+of(?![\p{L}\p{N}])/iu

const SYMBOL_CENTS_RE =
  /([€$£])(\d{1,3}(?:,\d{3})*|\d+)[ \t]+and[ \t]+(\d{1,2})[ \t]+(?:cents?|pence)(?![\p{L}\p{N}])/giu

const CHF_CENTS_RE =
  /\b(CHF[ \t]+)(\d{1,3}(?:,\d{3})*|\d+)[ \t]+and[ \t]+(\d{1,2})[ \t]+(?:cents?|centimes?)(?![\p{L}\p{N}])/giu

const PHONE_CANDIDATE_RE = /(?<![\d.,:/\-+])(\d+(?:[ \t.]+\d+)*)(?![\d.,:/\-])/g

const PHONE_CUE_RE =
  /\b(?:call|phone|tel|telephone|mobile|cell|number|dial|text|sms|reach|ring|fax|hotline|ext|extension)\b/i

const PHONE_ANTI_CUE_RE = /\b(?:invoice|order|account|id|reference|ref|ticket|sku|serial|tracking|pin|code)\b/i

const CURRENCY_BEFORE_RE = /(?:[€$£¥]|\b(?:CHF|EUR|USD|GBP))[ \t]*$/i
const CURRENCY_OR_PERCENT_AFTER_RE = /^[ \t]*(?:%|percent|euros?|dollars?|pounds?|francs?)(?![\p{L}\p{N}])/iu

function canAdditiveMerge(a: number, b: number): boolean {
  if (a >= 1900 && a <= 2099) return false
  if (a < 20 || b <= 0) return false
  let place = 1
  while (a % (place * 10) === 0) {
    place *= 10
  }
  return place >= 10 && b < place
}

function mergeNumericFragments(text: string): string {
  let out = text
  for (let i = 0; i < 4; i += 1) {
    let changed = false
    const next = out.replace(FRAGMENT_MERGE_RE, (match, leftStr: string, rightStr: string) => {
      const left = Number.parseInt(leftStr, 10)
      const right = Number.parseInt(rightStr, 10)
      if (!canAdditiveMerge(left, right)) return match
      changed = true
      return String(left + right)
    })
    out = next
    if (!changed) break
  }
  return out
}

function formatWithThousands(rawNumber: string): string {
  const clean = rawNumber.replace(/,/g, '')
  const [intPart, decPart] = clean.split('.')
  const formattedInt = (intPart as string).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt
}

function padTwoDigits(raw: string): string {
  return raw.length === 1 ? `0${raw}` : raw
}

function styleCurrencies(text: string): string {
  let out = text

  // EUR first
  out = out.replace(EURO_RE, (_m, amount: string) => `€${formatWithThousands(amount)}`)

  // USD (leave qualified foreign dollars untouched)
  out = out.replace(DOLLAR_RE, (match, amount: string, foreign: string | undefined) => {
    if (foreign) return match
    return `$${formatWithThousands(amount)}`
  })

  // GBP (leave foreign pounds and weight phrases untouched)
  out = out.replace(POUND_RE, (match, amount: string, foreign: string | undefined, offset: number) => {
    if (foreign) return match
    const before = out.slice(Math.max(0, offset - 24), offset)
    const after = out.slice(offset + match.length)
    if (WEIGHT_VERB_BEFORE_RE.test(before) || FOLLOWING_OF_RE.test(after)) return match
    return `£${formatWithThousands(amount)}`
  })

  // CHF (leave non-Swiss francs untouched)
  out = out.replace(FRANC_RE, (match, amount: string, foreign: string | undefined, offset: number) => {
    if (foreign) return match
    const before = out.slice(Math.max(0, offset - 8), offset)
    if (/\bCHF[ \t]+$/i.test(before)) return match
    return `CHF ${formatWithThousands(amount)}`
  })

  // Combine spoken cents / pence / centimes onto styled currency amounts.
  out = out.replace(SYMBOL_CENTS_RE, (_m, sym: string, whole: string, cents: string) => {
    return `${sym}${whole}.${padTwoDigits(cents)}`
  })
  out = out.replace(CHF_CENTS_RE, (_m, prefix: string, whole: string, cents: string) => {
    return `${prefix}${whole}.${padTwoDigits(cents)}`
  })

  return out
}

function recentClauseWindow(text: string, offset: number): string {
  const start = Math.max(0, offset - 48)
  const slice = text.slice(start, offset)
  const lastBreak = Math.max(
    slice.lastIndexOf('\n'),
    slice.lastIndexOf('.'),
    slice.lastIndexOf('!'),
    slice.lastIndexOf('?')
  )
  return lastBreak === -1 ? slice : slice.slice(lastBreak + 1)
}

function recomposePhoneNumbers(text: string): string {
  return text.replace(PHONE_CANDIDATE_RE, (match, _group: string, offset: number) => {
    const digits = match.replace(/[^\d]/g, '')
    if (digits.length !== 7 && digits.length !== 10 && !(digits.length === 11 && digits.startsWith('1'))) {
      return match
    }

    const beforeWindow = recentClauseWindow(text, offset)
    const afterSlice = text.slice(offset + match.length, offset + match.length + 16)

    // Block on currency or percent adjacency.
    if (CURRENCY_BEFORE_RE.test(beforeWindow) || CURRENCY_OR_PERCENT_AFTER_RE.test(afterSlice)) {
      return match
    }

    // Block on anti-cues (anti-cue overrides generic cues like "number").
    if (PHONE_ANTI_CUE_RE.test(beforeWindow)) {
      return match
    }

    const hasSeparator = /[ \t.]/.test(match)
    const hasPhoneCue = PHONE_CUE_RE.test(beforeWindow)

    if (digits.length === 7) {
      if (!hasPhoneCue || !hasSeparator) return match
      return `${digits.slice(0, 3)}-${digits.slice(3)}`
    }

    if (digits.length === 10) {
      if (!hasSeparator && !hasPhoneCue) return match
      return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`
    }

    // 11-digit NANP with leading 1
    if (!hasSeparator && !hasPhoneCue) return match
    return `1-${digits.slice(1, 4)}-${digits.slice(4, 7)}-${digits.slice(7)}`
  })
}

/**
 * Merges unit-anchored numeric fragments, styles EUR/USD/GBP/CHF currencies, and recomposes
 * cue-gated phone numbers without altering IDs, years, or foreign currency phrases.
 */
export function applyNumberAndCurrencyStyling(text: string): string {
  if (!text) return text
  const merged = mergeNumericFragments(text)
  const styled = styleCurrencies(merged)
  return recomposePhoneNumbers(styled)
}
