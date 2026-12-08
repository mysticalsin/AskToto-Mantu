/**
 * Inverse text normalisation for the DISPLAY layer: spoken times and percentages shown the way people write
 * them ("ten thirty" -> "10:30", "dez e meia" -> "10h30", "50 por cento" -> "50%"). The stored transcript is
 * never changed; only what is rendered. English, French, Portuguese and Spanish are supported, any other
 * language is returned untouched.
 *
 * Conservative on purpose: a spoken time is rewritten only when a clock cue makes the reading unambiguous (a
 * preposition such as "at", "à", "às" or "a las" before it, or the phrase standing alone as a segment), and a
 * bare count ("ten thirty people", "dix heures dans le froid") is never touched.
 */
import type { CustomSpokenRule } from './dictation-options'
import { detectLanguage } from './lang-id'

type Lang = 'English' | 'French' | 'Portuguese' | 'Spanish'

const NBSP = ' '
const BEFORE = '(?<![\\p{L}\\p{N}])'
const AFTER = '(?![\\p{L}\\p{N}-])'

/** "one|uno=1, two=2": comma separated entries, alternatives joined by "|". */
function table(entries: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const entry of entries.split(',')) {
    const [names, value] = entry.trim().split('=')
    for (const name of names.split('|')) out[name] = Number(value)
  }
  return out
}

interface Locale {
  prepositions: string
  hours: Record<string, number>
  minutes: Record<string, number>
  /** Regex source for one clock phrase with named groups h, optional n (hour noun) and optional m (minutes). */
  clock: (hours: string, minutes: string) => string
  /** The phrase must carry the hour noun or minutes, so a bare "às dez" is never read as a time. */
  needsNounOrMinutes: boolean
  format: (hour: number, minute: number) => string
  percent: RegExp
  percentOut: (n: string) => string
  /** Digit times ("10:30", "10 h 30") re-spelled for the locale. */
  digitTime: RegExp
  digitOut: (hour: string, minute: string) => string
}

const two = (m: number): string => String(m).padStart(2, '0')
const hMinute = (h: number, m: number): string => (m === 0 ? `${h}h` : `${h}h${two(m)}`)

const LOCALES: Record<Lang, Locale> = {
  English: {
    prepositions: 'at|by|around|until|till|before|after|from|since|to',
    hours: table('one=1,two=2,three=3,four=4,five=5,six=6,seven=7,eight=8,nine=9,ten=10,eleven=11,twelve=12'),
    minutes: table(
      'fifteen=15,twenty=20,twenty-five|twenty five=25,thirty=30,thirty-five|thirty five=35,forty=40,' +
        'forty-five|forty five=45,fifty=50,fifty-five|fifty five=55,oh five|o five=5,oh six|o six=6,' +
        'oh seven|o seven=7,oh eight|o eight=8,oh nine|o nine=9'
    ),
    clock: (h, m) => `(?<h>${h})\\s+(?<m>${m})`,
    needsNounOrMinutes: false,
    format: (h, m) => `${h}:${two(m)}`,
    percent: /(\d+(?:[.,]\d+)?)\s*percent(?![\p{L}])/giu,
    percentOut: (n) => `${n}%`,
    digitTime: /(?<![\d:])(\d{1,2})\s?h\s?([0-5]\d)(?![\d:])/giu,
    digitOut: (h, m) => `${h}:${m}`
  },
  French: {
    prepositions: "à|vers|avant|après|dès|jusqu'à|depuis",
    hours: table(
      'une|un=1,deux=2,trois=3,quatre=4,cinq=5,six=6,sept=7,huit=8,neuf=9,dix=10,onze=11,douze=12,treize=13,' +
        'quatorze=14,quinze=15,seize=16,dix-sept=17,dix-huit=18,dix-neuf=19,vingt=20,vingt et un|vingt-et-un=21,' +
        'vingt-deux=22,vingt-trois=23'
    ),
    minutes: table(
      'cinq=5,dix=10,quinze=15,vingt=20,vingt-cinq=25,trente=30,trente-cinq=35,quarante=40,quarante-cinq=45,' +
        'cinquante=50,cinquante-cinq=55,et demie|et demi=30,et quart=15'
    ),
    clock: (h, m) => `(?<h>${h})(?<n>\\s+heures?)(?:\\s+(?<m>${m}))?`,
    needsNounOrMinutes: false,
    format: hMinute,
    percent: /(\d+(?:[.,]\d+)?)\s*pour\s+cent(?![\p{L}])/giu,
    percentOut: (n) => `${n}${NBSP}%`,
    digitTime: /(?<![\d:])(\d{1,2})(?::|\s?h\s?)([0-5]\d)(?![\d:])/giu,
    digitOut: (h, m) => `${h}h${m}`
  },
  Portuguese: {
    prepositions: 'às|as|à|por volta das|até as|até às|depois das|antes das|desde as|das',
    hours: table('um|uma=1,dois|duas=2,três=3,quatro=4,cinco=5,seis=6,sete=7,oito=8,nove=9,dez=10,onze=11,doze=12'),
    minutes: table(
      'meia=30,cinco=5,dez=10,quinze=15,vinte=20,vinte e cinco=25,trinta=30,trinta e cinco=35,quarenta=40,' +
        'quarenta e cinco=45,cinquenta=50,cinquenta e cinco=55'
    ),
    clock: (h, m) => `(?<h>${h})(?<n>\\s+horas?)?(?:\\s+e\\s+(?<m>${m}))?`,
    needsNounOrMinutes: true,
    format: hMinute,
    percent: /(\d+(?:[.,]\d+)?)\s*por\s+cento(?![\p{L}])/giu,
    percentOut: (n) => `${n}%`,
    digitTime: /(?<![\d:])(\d{1,2})(?::|\s?h\s?)([0-5]\d)(?![\d:])/giu,
    digitOut: (h, m) => `${h}h${m}`
  },
  Spanish: {
    prepositions: 'a las|a la|las|hacia las|antes de las|después de las|desde las|hasta las|sobre las',
    hours: table('una|uno=1,dos=2,tres=3,cuatro=4,cinco=5,seis=6,siete=7,ocho=8,nueve=9,diez=10,once=11,doce=12'),
    minutes: table(
      'media=30,cuarto=15,cinco=5,diez=10,quince=15,veinte=20,veinticinco=25,treinta=30,treinta y cinco=35,' +
        'cuarenta=40,cuarenta y cinco=45,cincuenta=50,cincuenta y cinco=55'
    ),
    clock: (h, m) => `(?<h>${h})\\s+y\\s+(?<m>${m})`,
    needsNounOrMinutes: false,
    format: (h, m) => `${h}:${two(m)}`,
    percent: /(\d+(?:[.,]\d+)?)\s*por\s+ciento(?![\p{L}])/giu,
    percentOut: (n) => `${n}${NBSP}%`,
    digitTime: /(?<![\d:])(\d{1,2})\s?h\s?([0-5]\d)(?![\d:])/giu,
    digitOut: (h, m) => `${h}:${m}`
  }
}

const escape = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Regex alternation of a table's words, longest first, with any space matching a run of spaces. */
function alternation(words: Record<string, number>): string {
  return Object.keys(words)
    .sort((a, b) => b.length - a.length)
    .map((w) => escape(w).replace(/ /g, '\\s+'))
    .join('|')
}

function lookup(words: Record<string, number>, found: string | undefined): number | undefined {
  return found === undefined ? undefined : words[found.toLowerCase().replace(/\s+/g, ' ')]
}

const REGEXES = new Map<Lang, { withPrep: RegExp; standalone: RegExp }>()

function clockRegexes(lang: Lang): { withPrep: RegExp; standalone: RegExp } {
  const cached = REGEXES.get(lang)
  if (cached) return cached
  const loc = LOCALES[lang]
  const phrase = loc.clock(alternation(loc.hours), alternation(loc.minutes))
  const made = {
    withPrep: new RegExp(`${BEFORE}(?<p>${loc.prepositions})(?<gap>\\s+)${phrase}${AFTER}`, 'giu'),
    standalone: new RegExp(`(?<=^|[.!?;:]\\s+|[.!?;:])${phrase}(?=$|[.,!?;:])`, 'giu')
  }
  REGEXES.set(lang, made)
  return made
}

function rewriteClock(text: string, lang: Lang): string {
  const loc = LOCALES[lang]
  const { withPrep, standalone } = clockRegexes(lang)
  const rewrite = (re: RegExp, prefixed: boolean): void => {
    text = replaceUnprotected(text, re, (...args: unknown[]) => {
      const whole = String(args[0])
      const g = args[args.length - 1] as Record<string, string | undefined>
      const hour = lookup(loc.hours, g.h)
      const minute = g.m === undefined ? 0 : lookup(loc.minutes, g.m)
      if (hour === undefined || minute === undefined) return whole
      if (loc.needsNounOrMinutes && g.m === undefined && g.n === undefined) return whole
      const time = loc.format(hour, minute)
      return prefixed ? `${g.p}${g.gap}${time}` : time
    })
  }
  rewrite(withPrep, true)
  rewrite(standalone, false)
  return text
}

/** English "half past ten", "quarter past nine", "quarter to ten": unambiguous without a preposition. */
function rewriteEnglishRelative(text: string): string {
  const hours = LOCALES.English.hours
  const kind = 'half past|quarter past|quarter to'
  const re = new RegExp(`${BEFORE}(?<kind>${kind})\\s+(?<h>${alternation(hours)})${AFTER}`, 'giu')
  return replaceUnprotected(text, re, (...args: unknown[]) => {
    const g = args[args.length - 1] as { kind: string; h: string }
    const h = lookup(hours, g.h)
    if (h === undefined) return String(args[0])
    const kind = g.kind.toLowerCase()
    if (kind === 'half past') return `${h}:30`
    if (kind === 'quarter past') return `${h}:15`
    return `${h === 1 ? 12 : h - 1}:45`
  })
}

/**
 * Compact clock digits after at/before/after/until/till only.
 * 3-4 digits convert only with an explicit am/pm/o'clock.
 * Bare 10xx-12xx (minutes 15/30/45) converts only at a clause end, so a following word stays a quantity.
 * "at 1030." still becomes "at 10:30." A decimal or percent does not.
 */
function rewriteEnglishCompactDigits(text: string): string {
  const preps = 'at|before|after|until|till'
  const suffix = "a\\.m\\.|p\\.m\\.|am|pm|o'clock"
  const withSuffix = new RegExp(
    `${BEFORE}(?<p>${preps})(?<gap>\\s+)(?<h>1[0-2]|[1-9])(?<m>15|30|45)(?<suf>\\s*(?:${suffix}))${AFTER}`,
    'giu'
  )
  const fourDigit = new RegExp(
    `${BEFORE}(?<p>${preps})(?<gap>\\s+)(?<h>1[0-2])(?<m>15|30|45)(?<tail>\\s*(?:[.,;:!?]+(?!\\d)|$))`,
    'giu'
  )
  const apply = (re: RegExp): void => {
    text = replaceUnprotected(text, re, (...args: unknown[]) => {
      const g = args[args.length - 1] as {
        p: string
        gap: string
        h: string
        m: string
        suf?: string
        tail?: string
      }
      return `${g.p}${g.gap}${Number(g.h)}:${g.m}${g.suf ?? ''}${g.tail ?? ''}`
    })
  }
  apply(withSuffix)
  apply(fourDigit)
  return text
}

function rewriteDigitTimes(text: string, loc: Locale): string {
  return replaceUnprotected(text, loc.digitTime, (whole: unknown, h: unknown, m: unknown) => {
    const wholeStr = String(whole)
    const hourStr = String(h)
    const minStr = String(m)
    return Number(hourStr) > 23 ? wholeStr : loc.digitOut(String(Number(hourStr)), minStr)
  })
}

const ENGLISH_FRACTIONS: Readonly<Record<string, string>> = {
  'one half': '1/2',
  'one third': '1/3',
  'two thirds': '2/3',
  'one quarter': '1/4',
  'one fourth': '1/4',
  'three quarters': '3/4',
  'three fourths': '3/4',
  'one fifth': '1/5',
  'two fifths': '2/5',
  'three fifths': '3/5',
  'four fifths': '4/5',
  'one sixth': '1/6',
  'five sixths': '5/6',
  'one eighth': '1/8',
  'three eighths': '3/8',
  'five eighths': '5/8',
  'seven eighths': '7/8',
  'one tenth': '1/10',
  'three tenths': '3/10',
  'seven tenths': '7/10',
  'nine tenths': '9/10'
}

const FRACTION_RE = new RegExp(
  `${BEFORE}(?<frac>${Object.keys(ENGLISH_FRACTIONS)
    .sort((a, b) => b.length - a.length)
    .map((k) => escape(k).replace(/ /g, '(?:\\s+|-)'))
    .join('|')})${AFTER}`,
  'giu'
)

function rewriteEnglishFractions(text: string): string {
  return replaceUnprotected(text, FRACTION_RE, (...args: unknown[]) => {
    const g = args[args.length - 1] as { frac: string }
    const key = g.frac.toLowerCase().replace(/[\s-]+/g, ' ')
    return ENGLISH_FRACTIONS[key] ?? String(args[0])
  })
}

const ORDINAL_TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90
}

const ORDINAL_ONES: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9
}

const STANDALONE_ORDINALS: Readonly<Record<string, string>> = {
  eleventh: '11th',
  twelfth: '12th',
  thirteenth: '13th',
  fourteenth: '14th',
  fifteenth: '15th',
  sixteenth: '16th',
  seventeenth: '17th',
  eighteenth: '18th',
  nineteenth: '19th',
  twentieth: '20th',
  thirtieth: '30th',
  fortieth: '40th',
  fiftieth: '50th',
  sixtieth: '60th',
  seventieth: '70th',
  eightieth: '80th',
  ninetieth: '90th',
  'one hundredth': '100th'
}

const SMALL_DATE_ORDINALS: Readonly<Record<string, string>> = {
  first: '1st',
  second: '2nd',
  third: '3rd',
  fourth: '4th',
  fifth: '5th',
  sixth: '6th',
  seventh: '7th',
  eighth: '8th',
  ninth: '9th',
  tenth: '10th'
}

const ENGLISH_MONTHS =
  'January|February|March|April|May|June|July|August|September|October|November|December'

function ordinalSuffix(n: number): string {
  const mod100 = n % 100
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`
  const mod10 = n % 10
  if (mod10 === 1) return `${n}st`
  if (mod10 === 2) return `${n}nd`
  if (mod10 === 3) return `${n}rd`
  return `${n}th`
}

const COMPOUND_ORDINAL_RE = new RegExp(
  `${BEFORE}(?<ten>${Object.keys(ORDINAL_TENS).join('|')})(?:\\s+|-)(?<one>${Object.keys(ORDINAL_ONES).join('|')})${AFTER}`,
  'giu'
)

const STANDALONE_ORDINAL_RE = new RegExp(
  `${BEFORE}(?<ord>${Object.keys(STANDALONE_ORDINALS)
    .sort((a, b) => b.length - a.length)
    .map((k) => escape(k).replace(/ /g, '\\s+'))
    .join('|')})${AFTER}`,
  'giu'
)

const DATE_ORDINAL_RE = new RegExp(
  `${BEFORE}(?<month>${ENGLISH_MONTHS})(?<gap>\\s+)(?<ord>${Object.keys(SMALL_DATE_ORDINALS).join('|')})${AFTER}`,
  'giu'
)

function rewriteEnglishOrdinals(text: string): string {
  let out = replaceUnprotected(text, COMPOUND_ORDINAL_RE, (...args: unknown[]) => {
    const g = args[args.length - 1] as { ten: string; one: string }
    const t = ORDINAL_TENS[g.ten.toLowerCase()]
    const o = ORDINAL_ONES[g.one.toLowerCase()]
    return t !== undefined && o !== undefined ? ordinalSuffix(t + o) : String(args[0])
  })
  out = replaceUnprotected(out, STANDALONE_ORDINAL_RE, (...args: unknown[]) => {
    const g = args[args.length - 1] as { ord: string }
    const key = g.ord.toLowerCase().replace(/\s+/g, ' ')
    return STANDALONE_ORDINALS[key] ?? String(args[0])
  })
  out = replaceUnprotected(out, DATE_ORDINAL_RE, (...args: unknown[]) => {
    const g = args[args.length - 1] as { month: string; gap: string; ord: string }
    const mapped = SMALL_DATE_ORDINALS[g.ord.toLowerCase()]
    return mapped ? `${g.month}${g.gap}${mapped}` : String(args[0])
  })
  return out
}

const CARDINAL_UNITS: Readonly<Record<string, number>> = {
  zero: 0,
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
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19
}

const CARDINAL_TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90
}

const MEASUREMENT_UNITS: Readonly<Record<string, string>> = {
  'kilometers per hour': 'km/h',
  'kilometres per hour': 'km/h',
  'miles per hour': 'mph',
  kilometers: 'km',
  kilometer: 'km',
  kilometres: 'km',
  kilometre: 'km',
  centimeters: 'cm',
  centimeter: 'cm',
  centimetres: 'cm',
  centimetre: 'cm',
  millimeters: 'mm',
  millimeter: 'mm',
  millimetres: 'mm',
  millimetre: 'mm',
  meters: 'm',
  meter: 'm',
  metres: 'm',
  metre: 'm',
  kilograms: 'kg',
  kilogram: 'kg',
  milligrams: 'mg',
  milligram: 'mg',
  grams: 'g',
  gram: 'g',
  milliliters: 'mL',
  milliliter: 'mL',
  millilitres: 'mL',
  millilitre: 'mL',
  liters: 'L',
  liter: 'L',
  litres: 'L',
  litre: 'L',
  kilobytes: 'KB',
  kilobyte: 'KB',
  megabytes: 'MB',
  megabyte: 'MB',
  gigabytes: 'GB',
  gigabyte: 'GB',
  terabytes: 'TB',
  terabyte: 'TB',
  milliseconds: 'ms',
  millisecond: 'ms',
  kilohertz: 'kHz',
  megahertz: 'MHz',
  gigahertz: 'GHz'
}

const SINGLE_UNIT_WORDS = Object.keys(CARDINAL_UNITS).join('|')
const TENS_WORDS = Object.keys(CARDINAL_TENS).join('|')
const SMALL_ONES = 'one|two|three|four|five|six|seven|eight|nine'
const MEASURE_QTY =
  `(?:\\d+(?:[.,]\\d+)?|` +
  `(?:${SMALL_ONES})\\s+thousand|` +
  `(?:${SMALL_ONES})\\s+hundred(?:\\s+(?:and\\s+)?(?:(?:${TENS_WORDS})(?:(?:\\s+|-)(?:${SMALL_ONES}))?|${SINGLE_UNIT_WORDS}))?|` +
  `(?:${TENS_WORDS})(?:(?:\\s+|-)(?:${SMALL_ONES}))?|` +
  `${SINGLE_UNIT_WORDS})`

const MEASURE_UNIT_ALT = Object.keys(MEASUREMENT_UNITS)
  .sort((a, b) => b.length - a.length)
  .map((u) => escape(u).replace(/ /g, '\\s+'))
  .join('|')

const MEASUREMENT_RE = new RegExp(
  `${BEFORE}(?<qty>${MEASURE_QTY})\\s+(?<unit>${MEASURE_UNIT_ALT})${AFTER}`,
  'giu'
)

function parseEnglishCardinal(raw: string): string | null {
  const clean = raw.trim().toLowerCase()
  if (/^\d+(?:[.,]\d+)?$/.test(clean)) return clean
  const tokens = clean.replace(/-/g, ' ').split(/\s+/).filter((t) => t !== 'and')
  let total = 0
  let current = 0
  for (const tok of tokens) {
    if (tok === 'hundred') {
      current = (current === 0 ? 1 : current) * 100
    } else if (tok === 'thousand') {
      total += (current === 0 ? 1 : current) * 1000
      current = 0
    } else if (tok in CARDINAL_TENS) {
      current += CARDINAL_TENS[tok] as number
    } else if (tok in CARDINAL_UNITS) {
      current += CARDINAL_UNITS[tok] as number
    } else {
      return null
    }
  }
  return String(total + current)
}

function rewriteEnglishMeasurements(text: string): string {
  return replaceUnprotected(text, MEASUREMENT_RE, (...args: unknown[]) => {
    const g = args[args.length - 1] as { qty: string; unit: string }
    const num = parseEnglishCardinal(g.qty)
    const sym = MEASUREMENT_UNITS[g.unit.toLowerCase().replace(/\s+/g, ' ')]
    if (!num || !sym) return String(args[0])
    return `${num} ${sym}`
  })
}

const PROTECTED_RULE_SPAN_RE =
  /https?:\/\/[^\s<>)"']+|mailto:[^\s<>)"']+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?:^|(?<=[\s("']))(?:~\/[\p{L}\p{N}._~/-]+|\/[\p{L}\p{N}._~-]+(?:\/[\p{L}\p{N}._~-]+)+|[A-Za-z]:\\[^\s<>)"']+)/giu

function findProtectedSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = []
  for (const match of text.matchAll(PROTECTED_RULE_SPAN_RE)) {
    const start = match.index ?? 0
    spans.push({ start, end: start + match[0].length })
  }
  return spans
}

function overlapsProtected(start: number, end: number, spans: ReadonlyArray<{ start: number; end: number }>): boolean {
  for (const span of spans) {
    if (start < span.end && end > span.start) return true
  }
  return false
}

function replaceUnprotected(
  text: string,
  re: RegExp,
  replacer: (...args: unknown[]) => string
): string {
  const protectedSpans = findProtectedSpans(text)
  if (protectedSpans.length === 0) return text.replace(re, replacer)
  return text.replace(re, (...args: unknown[]) => {
    const whole = String(args[0])
    const last = args[args.length - 1]
    const offset = (
      typeof last === 'object' && last !== null ? args[args.length - 3] : args[args.length - 2]
    ) as number
    if (overlapsProtected(offset, offset + whole.length, protectedSpans)) return whole
    return replacer(...args)
  })
}

/**
 * Applies user-defined spoken-to-written rules deterministically in a single pass
 * on Unicode word boundaries, longest spoken phrase first, skipping disabled rules
 * and protected URL/email/path spans without re-scanning already-replaced spans.
 */
export function applyCustomSpokenRules(text: string, rules: readonly CustomSpokenRule[] | undefined): string {
  if (!text || !rules || rules.length === 0) return text
  const active = rules
    .filter((r) => r.enabled !== false && r.spoken.trim().length > 0 && r.written.trim().length > 0)
    .map((r) => ({ spoken: r.spoken.trim().replace(/\s+/g, ' '), written: r.written.trim() }))
    .sort((a, b) => b.spoken.length - a.spoken.length)
  if (active.length === 0) return text

  const lookupMap = new Map<string, string>()
  const patterns: string[] = []
  for (const rule of active) {
    const key = rule.spoken.toLowerCase()
    if (lookupMap.has(key)) continue
    lookupMap.set(key, rule.written)
    patterns.push(escape(rule.spoken).replace(/ /g, '\\s+'))
  }
  if (patterns.length === 0) return text

  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${patterns.join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
  return replaceUnprotected(text, re, (match: unknown) => {
    const raw = String(match)
    const key = raw.toLowerCase().replace(/\s+/g, ' ')
    return lookupMap.get(key) ?? raw
  })
}

export interface FormatSpokenNumbersOptions {
  readonly customSpokenRules?: readonly CustomSpokenRule[]
}

function languageOf(text: string, language?: string | null): Lang | null {
  const name = language ?? detectLanguage(text).lang
  return name === 'English' || name === 'French' || name === 'Portuguese' || name === 'Spanish' ? name : null
}

/** Display form of a transcript segment. `language` is the tagged language name; untagged text is detected. */
export function formatSpokenNumbers(
  text: string,
  language?: string | null,
  options?: FormatSpokenNumbersOptions
): string {
  if (!text) return text
  const lang = languageOf(text, language)
  let out = text
  if (lang) {
    const loc = LOCALES[lang]
    out = rewriteDigitTimes(out, loc)
    if (lang === 'English') {
      out = rewriteEnglishCompactDigits(out)
      out = rewriteEnglishRelative(out)
    }
    out = rewriteClock(out, lang)
    if (lang === 'English') {
      out = rewriteEnglishFractions(out)
      out = rewriteEnglishOrdinals(out)
      out = rewriteEnglishMeasurements(out)
    }
    out = replaceUnprotected(out, loc.percent, (_whole: unknown, n: unknown) => loc.percentOut(String(n)))
  }
  if (options?.customSpokenRules && options.customSpokenRules.length > 0) {
    out = applyCustomSpokenRules(out, options.customSpokenRules)
  }
  return out
}

export function transcriptDisplayText(line: { text: string; lang?: string | null }): string {
  return formatSpokenNumbers(line.text, line.lang)
}
