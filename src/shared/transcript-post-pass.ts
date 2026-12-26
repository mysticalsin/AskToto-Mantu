/**
 * Saved-transcript cleanup for spoken emails, currency symbols, percent signs, and digit-by-digit runs.
 * Cued and standalone clocks stay spoken: the display layer writes 10:30, 1:05, and 10h30. A cued
 * hour from 1 to 12, then oh or o, then a minute, stays spoken when another number word follows.
 * Ten, eleven, twelve, dix, onze, and douze sit outside the digit map, so the guard reads the hour
 * from the token before oh. French heures clocks stay spoken for the same reason.
 * A stored 10h30 would not score as "10 heures 30". Symbols become the words that were spoken ($ → dollars,
 * % → percent / pour cent) so a later display pass can render them, and so a glued 150$ does not drop
 * the currency word.
 * Ordinary words stay put: "at", "point", "team", and a lone "two" are not rewritten.
 */
import { BUILTIN_TERMS } from './asr-term-corrector'
import { detectLanguage } from './lang-id'

type Lang = 'English' | 'French'

const AMOUNT = `(?:${[
  String.raw`\d{1,3}(?:[ \u00A0]\d{3})+(?:,\d+)?`,
  String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?`,
  String.raw`\d{1,3}(?:\.\d{3})+(?:,\d+)?`,
  String.raw`\d+(?:[.,]\d+)?`
].join('|')})`
const CUE = String.raw`(?:a|à)r{1,2}obas(?:e|es)?`
const LABEL = String.raw`[\p{L}\p{N}-]+`
const TLD_ALIAS: Record<string, string> = { exemple: 'example' }
const TLDS = new Set([
  'example',
  'com',
  'org',
  'net',
  'io',
  'fr',
  'ca',
  'uk',
  'de',
  'eu',
  'co',
  'app',
  'dev',
  'ai',
  'info',
  'test',
  'invalid',
  'edu',
  'gov'
])
const LOCAL_STOP = new Set([
  'the', 'a', 'an', 'to', 'for', 'and', 'or', 'of', 'it', 'its', 'at', 'in', 'on',
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'au', 'ce', 'je', 'il', 'et',
  'de', 'se', 'en', 'par', 'pour', 'sur', 'avec', 'dot', 'point'
])
const MULTIPLIER = new Set(['hundred', 'thousand', 'million', 'mille', 'cent', 'cents'])
const CLOCK_HOUR = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'])
const EN_HIGH_HOUR = new Set(['ten', 'eleven', 'twelve'])
const FR_HIGH_HOUR = new Set(['dix', 'onze', 'douze'])
const CLOCK_OH_MINUTE = new Set(['five', 'six', 'seven', 'eight', 'nine'])
const CLOCK_CUE = new Set(['at', 'by', 'around', 'until', 'till', 'before', 'after', 'from', 'since', 'to'])
const FR_CLOCK_CUE = new Set(['a', 'vers', 'avant', 'apres', 'des', 'jusqua', 'depuis'])
const EN_DIGIT: Record<string, string> = {
  zero: '0',
  oh: '0',
  o: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9'
}
const FR_DIGIT: Record<string, string> = {
  zero: '0', un: '1', une: '1', deux: '2', trois: '3', quatre: '4', cinq: '5', six: '6', sept: '7', huit: '8', neuf: '9'
}

function foldKey(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

function lowerLabel(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

function domainTerms(): string[] {
  const out: string[] = []
  for (const term of BUILTIN_TERMS) {
    if (/\s/u.test(term)) continue
    const folded = foldKey(term)
    if (folded.length >= 4 && folded.length <= 24) out.push(folded)
  }
  return out
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    let best = row[0]
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      if (row[j] < best) best = row[j]
    }
    if (best > limit) return limit + 1
    prev = row
  }
  return prev[b.length]
}

/** A broken domain snaps to one builtin term within one edit. A tie, or no term, stays unwritten. */
function snapDomain(candidates: string[]): string | null {
  let best: { term: string; distance: number } | null = null
  let tied = false
  for (const candidate of candidates) {
    const folded = foldKey(candidate)
    if (folded.length < 2) continue
    for (const term of domainTerms()) {
      if (Math.abs(folded.length - term.length) > 1) continue
      const distance = editDistance(folded, term, 1)
      if (distance > 1) continue
      if (!best || distance < best.distance) {
        best = { term, distance }
        tied = false
      } else if (distance === best.distance && term !== best.term) tied = true
    }
  }
  return !best || tied ? null : best.term
}

function emailFrom(local: string, labels: string[]): string | null {
  const head = lowerLabel(local)
  if (head.length < 2 || head.length > 64 || LOCAL_STOP.has(head)) return null
  if (labels.length < 2) return null
  const zoneRaw = lowerLabel(labels[labels.length - 1])
  const zone = TLD_ALIAS[zoneRaw] ?? zoneRaw
  if (!TLDS.has(zone)) return null
  const domain = labels.slice(0, -1).map(lowerLabel)
  if (domain.some((part) => part.length < 2 || part.length > 63)) return null
  return `${head}@${domain.join('.')}.${zone}`
}

function replaceEmail(text: string, re: RegExp, labelsOf: (groups: string[]) => string[] | null): string {
  return text.replace(re, (whole, ...groups: string[]) => {
    const pre = groups[0] ?? ''
    const local = groups[1] ?? ''
    const labels = labelsOf(groups)
    if (!labels) return whole
    const email = emailFrom(local, labels)
    return email ? `${pre}${email}` : whole
  })
}

function rewriteEmails(text: string): string {
  const edge = String.raw`(^|[^\p{L}\p{N}])`
  const end = String.raw`(?![\p{L}\p{N}])`
  let out = replaceEmail(
    text,
    new RegExp(`${edge}([\\p{L}\\p{N}]+)\\s+at\\s+(${LABEL}(?:\\s+dot\\s+${LABEL})+)${end}`, 'giu'),
    (groups) => (groups[2] ? groups[2].split(/\s+dot\s+/iu) : null)
  )
  out = replaceEmail(
    out,
    new RegExp(`${edge}([\\p{L}\\p{N}]+)\\s+at\\s+(${LABEL})\\.(${LABEL})${end}`, 'giu'),
    (groups) => (groups[2] && groups[3] ? [groups[2], groups[3]] : null)
  )
  out = replaceEmail(
    out,
    new RegExp(`${edge}([\\p{L}\\p{N}]+)\\s+${CUE}\\s+(${LABEL}(?:\\s+point\\s+${LABEL})+)${end}`, 'giu'),
    (groups) => (groups[2] ? groups[2].split(/\s+point\s+/iu) : null)
  )
  out = replaceEmail(
    out,
    new RegExp(`${edge}([\\p{L}\\p{N}]+)\\s+${CUE}\\s+(${LABEL})\\.(${LABEL})${end}`, 'giu'),
    (groups) => (groups[2] && groups[3] ? [groups[2], groups[3]] : null)
  )
  out = out.replace(
    new RegExp(`${edge}([\\p{L}\\p{N}]+)\\s+at([\\p{L}\\p{N}]+)\\s+to\\.(${LABEL})${end}`, 'giu'),
    (whole: string, pre: string, local: string, prefix: string, tld: string) => {
      const domain = snapDomain([`${prefix}to`, `${prefix}tu`, `${prefix}two`])
      const email = domain ? emailFrom(local, [domain, tld]) : null
      return email ? `${pre}${email}` : whole
    }
  )
  const splitCue = new RegExp(`^(${CUE})([\\p{L}\\p{N}]+)$`, 'iu')
  return out.replace(
    new RegExp(`${edge}([\\p{L}\\p{N}]+)\\s+(${CUE}[\\p{L}\\p{N}]+)\\.(${LABEL})${end}`, 'giu'),
    (whole: string, pre: string, local: string, mashed: string, tld: string) => {
      const parts = splitCue.exec(mashed)
      if (!parts) return whole
      const domain = snapDomain([parts[2]]) ?? lowerLabel(parts[2])
      const email = emailFrom(local, [domain, tld])
      return email ? `${pre}${email}` : whole
    }
  )
}

function gapOk(text: string, left: number, right: number): boolean {
  return /^[\s-]*$/u.test(text.slice(left, right))
}

function whitespaceOnly(text: string, left: number, right: number): boolean {
  return left < right && /^\s+$/u.test(text.slice(left, right))
}

type DigitTok = { start: number; end: number; key: string }

function clockCue(cueKey: string, hourKey: string): boolean {
  if (FR_HIGH_HOUR.has(hourKey)) return FR_CLOCK_CUE.has(cueKey)
  return CLOCK_CUE.has(cueKey)
}

/**
 * Hour + oh/o + minute stays spoken when the display would write H:MM.
 * A cued clock stays spoken when another digit-word follows ("one of us", "ten oh five one"):
 * the whole run stays words, and the display writes 1:05 or 10:05. Ten through twelve, and
 * French dix through douze, are not digit words, so the hour is the token before oh. A hyphen
 * between the tokens, or right after the minute ("one oh five-one"), is a code, so that run folds.
 */
function displayKeepsClock(
  text: string,
  run: DigitTok[],
  prev: DigitTok | undefined,
  earlier: DigitTok | undefined
): boolean {
  let tokens = run
  let cue = prev
  const head = run[0]
  const outsideHour = Boolean(prev && (EN_HIGH_HOUR.has(prev.key) || FR_HIGH_HOUR.has(prev.key)))
  if (
    prev &&
    head &&
    outsideHour &&
    (head.key === 'oh' || head.key === 'o') &&
    whitespaceOnly(text, prev.end, head.start)
  ) {
    tokens = [prev, ...run]
    cue = earlier
  }
  if (tokens.length < 3) return false
  const hour = tokens[0]
  const mid = tokens[1]
  const minute = tokens[2]
  if (!hour || !mid || !minute) return false
  const hourWord = CLOCK_HOUR.has(hour.key) || EN_HIGH_HOUR.has(hour.key) || FR_HIGH_HOUR.has(hour.key)
  const clockShape =
    hourWord &&
    (mid.key === 'oh' || mid.key === 'o') &&
    CLOCK_OH_MINUTE.has(minute.key) &&
    whitespaceOnly(text, hour.end, mid.start) &&
    whitespaceOnly(text, mid.end, minute.start)
  if (!clockShape) return false
  const cued = Boolean(cue && clockCue(cue.key, hour.key) && whitespaceOnly(text, cue.end, hour.start))
  if (tokens.length > 3) {
    const next = tokens[3]
    return cued && next !== undefined && whitespaceOnly(text, minute.end, next.start)
  }
  if (cued) return true
  const before = text.slice(0, hour.start).replace(/\s+$/u, '')
  const after = text.slice(minute.end).replace(/^\s+/u, '')
  const beforeOk = before.length === 0 || /[.!?;:]$/u.test(before)
  const afterOk = after.length === 0 || /^[.,!?;:]/u.test(after)
  return beforeOk && afterOk
}

function applyDigitMap(text: string, map: Record<string, string>): string {
  const toks: Array<{ start: number; end: number; key: string }> = []
  for (const match of text.matchAll(/[\p{L}\p{N}’']+/gu)) {
    const raw = match[0]
    const start = match.index ?? 0
    toks.push({ start, end: start + raw.length, key: foldKey(raw) })
  }
  const edits: Array<{ start: number; end: number; to: string }> = []
  let i = 0
  while (i < toks.length) {
    if (!Object.hasOwn(map, toks[i].key)) {
      i += 1
      continue
    }
    let j = i
    while (
      j + 1 < toks.length &&
      Object.hasOwn(map, toks[j + 1].key) &&
      gapOk(text, toks[j].end, toks[j + 1].start)
    ) {
      j += 1
    }
    const run = toks.slice(i, j + 1)
    const next = toks[j + 1]
    const prev = i > 0 ? toks[i - 1] : undefined
    const earlier = i > 1 ? toks[i - 2] : undefined
    const followedByMultiplier = Boolean(
      next && gapOk(text, run[run.length - 1].end, next.start) && MULTIPLIER.has(next.key)
    )
    const clock = displayKeepsClock(text, run, prev, earlier)
    if (run.length >= 3 && run.some((tok) => map[tok.key] === '0') && !followedByMultiplier && !clock) {
      edits.push({
        start: run[0].start,
        end: run[run.length - 1].end,
        to: run.map((tok) => map[tok.key]).join('')
      })
    }
    i = j + 1
  }
  let out = text
  for (let n = edits.length - 1; n >= 0; n -= 1) {
    const edit = edits[n]
    out = `${out.slice(0, edit.start)}${edit.to}${out.slice(edit.end)}`
  }
  return out
}

function rewriteDigitRuns(text: string, lang: Lang | null): string {
  const maps = lang === 'French' ? [FR_DIGIT] : lang === 'English' ? [EN_DIGIT] : [EN_DIGIT, FR_DIGIT]
  return maps.reduce((out, map) => applyDigitMap(out, map), text)
}

function expandCurrency(text: string): string {
  const words: Array<[string, string, boolean]> = [
    ['$', 'dollars', true],
    ['€', 'euros', false],
    ['£', 'pounds', false]
  ]
  let out = text
  for (const [symbol, word, withUs] of words) {
    const sym = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const us = withUs ? '(?:US|USD)?\\s*' : ''
    const tail = `(?:\\s+${word})?`
    const end = '(?![\\p{L}\\p{N}])'
    const start = '(?<![\\p{L}\\p{N}])'
    out = out.replace(new RegExp(`${start}${us}${sym}\\s*(${AMOUNT})${tail}${end}`, 'giu'), (_w, amount: string) => {
      return `${amount} ${word}`
    })
    out = out.replace(new RegExp(`${start}(${AMOUNT})\\s*${sym}${tail}${end}`, 'giu'), (_w, amount: string) => {
      return `${amount} ${word}`
    })
  }
  return out
}

function lineLanguage(text: string, language?: string | null): Lang | null {
  if (language === 'English' || language === 'French') return language
  if (language) return null
  const detected = detectLanguage(text).lang
  return detected === 'English' || detected === 'French' ? detected : null
}

function expandPercent(text: string, lang: Lang | null): string {
  const re = /(?<![\p{L}\p{N}])(\d+(?:[.,]\d+)?)\s*%+(?:\s+percent|\s+pour\s+cent)?/giu
  return text.replace(re, (_whole, raw: string) => {
    const french = lang === 'French' || (lang !== 'English' && /,\d{1,2}$/.test(raw))
    return french ? `${raw} pour cent` : `${raw} percent`
  })
}

/** Deterministic transcript cleanup. Empty input is returned as-is. A second pass changes nothing. */
export function applyTranscriptPostPass(text: string, language?: string | null): string {
  if (!text) return text
  const lang = lineLanguage(text, language)
  const emails = rewriteEmails(text)
  const digits = rewriteDigitRuns(emails, lang)
  return expandPercent(expandCurrency(digits), lang)
}
