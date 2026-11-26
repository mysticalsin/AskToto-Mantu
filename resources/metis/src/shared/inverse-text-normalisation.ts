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
    text = text.replace(re, (...args: unknown[]) => {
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
  return text.replace(re, (...args: unknown[]) => {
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
 * 3–4 digits convert only with an explicit am/pm/o'clock.
 * Bare 10xx–12xx (minutes 15/30/45) converts only at a clause end, so a following word stays a quantity.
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
    text = text.replace(re, (...args: unknown[]) => {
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
  return text.replace(loc.digitTime, (whole, h: string, m: string) =>
    Number(h) > 23 ? whole : loc.digitOut(String(Number(h)), m)
  )
}

function languageOf(text: string, language?: string | null): Lang | null {
  const name = language ?? detectLanguage(text).lang
  return name === 'English' || name === 'French' || name === 'Portuguese' || name === 'Spanish' ? name : null
}

/** Display form of a transcript segment. `language` is the tagged language name; untagged text is detected. */
export function formatSpokenNumbers(text: string, language?: string | null): string {
  if (!text) return text
  const lang = languageOf(text, language)
  if (!lang) return text
  const loc = LOCALES[lang]
  let out = rewriteDigitTimes(text, loc)
  if (lang === 'English') {
    out = rewriteEnglishCompactDigits(out)
    out = rewriteEnglishRelative(out)
  }
  out = rewriteClock(out, lang)
  return out.replace(loc.percent, (_whole, n: string) => loc.percentOut(n))
}

export function transcriptDisplayText(line: { text: string; lang?: string | null }): string {
  return formatSpokenNumbers(line.text, line.lang)
}
