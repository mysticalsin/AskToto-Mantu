/**
 * The ways a currency is written next to an amount (sign, code, English or French word), for grounding.ts.
 * Matching runs on already case-folded text. FAIL CLOSED: a qualified currency that is not listed here must never
 * pass for the unqualified one ("dollars australiens" is not USD).
 */

/** `inWords`: written as a word or a CHF/CAD code, not as a sign or an EUR/USD/GBP code. */
export type CurrencyMatch = { unit: string; start: number; end: number; inWords?: true }

const OTHER_DOLLAR =
  '(?:australiens?|néo-zélandais|mexicains?|singapouriens?|taïwanais|jamaïcains?|de hong[ -]kong|de singapour)'

// Order matters: the qualified forms are tried before the bare word they contain.
const WRITTEN: [string, string][] = [
  ['CAD', 'canadian dollars?|dollars? (?:canadiens?|cad)|cad'],
  ['CHF', 'swiss francs?|francs? suisses?|chf'],
  ['USD', `(?:us|u\\.s\\.|american) dollars?|dollars? (?:américains?|us)|dollars?(?! ${OTHER_DOLLAR}(?!\\p{L}))|usd`],
  ['EUR', 'euros?|eur'],
  ['GBP', '(?:british )?pounds?(?: sterling)?|livres? sterling|gbp']
]

const AFTER = WRITTEN.map(([unit, forms]) => [unit, new RegExp(`(?:${forms})(?!\\p{L})`, 'yu')] as const)
const BEFORE = [
  ['CAD', /(?<!\p{L})(?:(?:ca|c)\$|cad ?)$/u],
  ['CHF', /(?<!\p{L})chf ?$/u],
  ['EUR', /(?<!\p{L})(?:eur ?|€)$/u],
  ['USD', /(?<!\p{L})usd ?$|\$$/u],
  ['GBP', /(?<!\p{L})gbp ?$|£$/u]
] as const

/** "$ CA" and "$ canadiens" are Canadian dollars, not US dollars. */
const CANADIAN_AFTER_SIGN = / ?(?:cad|ca|canadiens?|canadian)(?!\p{L})/uy
/** "pounds of steel": pounds directly followed by "of" are a weight. "2 million dollars of revenue" stays money. */
const OF_SOMETHING = / of(?!\p{L})/uy
const SIGNS: Record<string, string> = { '€': 'EUR', $: 'USD', '£': 'GBP' }

/** The currency written at `pos`, or one space after it. */
export function currencyAfter(s: string, pos: number): CurrencyMatch | null {
  // "2 millions d'euros", "millions of dollars": the link word is only skipped after a magnitude word.
  const link = /(?:millions?|milliards?|billions?)$/.test(s.slice(0, pos)) ? / (?:de |of |d['’])/y : null
  const spots = s[pos] === ' ' ? [pos, pos + 1] : [pos]
  if (link) {
    link.lastIndex = pos
    if (link.test(s)) spots.push(link.lastIndex)
  }
  for (const start of spots) {
    const sign = SIGNS[s[start] ?? '']
    if (sign) {
      CANADIAN_AFTER_SIGN.lastIndex = start + 1
      if (sign === 'USD' && CANADIAN_AFTER_SIGN.test(s))
        return { unit: 'CAD', start, end: CANADIAN_AFTER_SIGN.lastIndex }
      return { unit: sign, start, end: start + 1 }
    }
    for (const [unit, re] of AFTER) {
      re.lastIndex = start
      if (!re.test(s)) continue
      const isCode = /^(eur|usd|gbp)$/.test(s.slice(start, re.lastIndex))
      OF_SOMETHING.lastIndex = re.lastIndex
      if (!isCode && unit === 'GBP' && OF_SOMETHING.test(s)) continue
      return { unit, start, end: re.lastIndex, ...(isCode ? {} : { inWords: true }) }
    }
  }
  return null
}

/** The currency sign or code ending at `pos` (a code may be followed by one space). */
export function currencyBefore(s: string, pos: number): CurrencyMatch | null {
  const head = s.slice(Math.max(0, pos - 5), pos)
  for (const [unit, re] of BEFORE) {
    const m = re.exec(head)
    if (m) return { unit, start: pos - m[0].length, end: pos, ...(/^(chf|cad)/.test(m[0]) ? { inWords: true } : {}) }
  }
  return null
}
