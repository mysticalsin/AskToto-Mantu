/**
 * What the speaker lines of a meeting correct, take over or take back (EN, FR, ES, PT). Used by later-statements.ts.
 * Narrow on purpose: a missed correction leaves a reading as it was, a wrong one damages a true fact.
 */
import { extractNumerals } from '@shared/grounding'
import { stripMeetingFrontmatter } from '../features/meetings/meeting-document'
import { allAtOnce, type Steps } from './in-steps'

export type Kind = 'day' | 'month' | 'weekday' | 'percent' | 'money' | 'count' | 'num'

export interface Mention {
  kind: Kind
  key: number
  raw: string
  /** Offsets of the value itself (not its unit or noun) in the text it was found in. */
  start: number
  end: number
  noun?: string
  /** For an amount: what its digits are multiplied by ("20k" is 1000). */
  scale?: number
}

export interface Correction {
  old: Mention
  next: Mention
  /** Speaker-line indexes of the old statement and of the correction. */
  oldLine: number
  line: number
  oldText: string
  /** A clear correction: the later value replaces the old one. Otherwise the fact is only unconfirmed. */
  certain: boolean
}

export interface Reading {
  lines: string[]
  names: string[]
  corrections: Correction[]
  takeovers: { line: number; name: string; object: string[] }[]
  reversals: { line: number; text: string }[]
  content: (text: string) => string[]
  isApproval: (text: string) => boolean
  isReversal: (text: string) => boolean
  isFirstPerson: (text: string) => boolean
}

/** Lower case without accents, one apostrophe, single spaces. Same length as the input for composed Latin text. */
const PLAIN = /^[\u0000-\u007f]*$/
const flat = (s: string): string =>
  PLAIN.test(s)
    ? s.toLowerCase()
    : s
        .normalize('NFC')
        .toLowerCase()
        .replace(/[’‘]/g, "'")
        .replace(/[^\u0000-\u007f]/g, (c) => c.normalize('NFD')[0])
export const fold = (s: string): string => flat(s).replace(/\s+/g, ' ').trim()

const words = (list: string): string[] => list.split(' ')

export const MONTHS = [
  words('january janvier enero janeiro'),
  words('february fevrier febrero fevereiro'),
  words('march mars marzo marco'),
  words('april avril abril abril'),
  words('may mai mayo maio'),
  words('june juin junio junho'),
  words('july juillet julio julho'),
  words('august aout agosto agosto'),
  words('september septembre septiembre setembro'),
  words('october octobre octubre outubro'),
  words('november novembre noviembre novembro'),
  words('december decembre diciembre dezembro')
]
export const WEEKDAYS = [
  words('monday lundi lunes segunda-feira segunda'),
  words('tuesday mardi martes terca terca-feira'),
  words('wednesday mercredi miercoles quarta-feira quarta'),
  words('thursday jeudi jueves quinta-feira quinta'),
  words('friday vendredi viernes sexta-feira sexta'),
  words('saturday samedi sabado'),
  words('sunday dimanche domingo')
]
const ORDINALS = words(
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth ' +
    'fifteenth sixteenth seventeenth eighteenth nineteenth twentieth'
)
  .concat(words('first second third fourth fifth sixth seventh eighth ninth').map((w) => `twenty[ -]${w}`))
  .concat(['thirtieth', 'thirty[ -]first'])
const ORDINAL = ORDINALS.map((w, i) => ({ re: new RegExp(`^${w}$`), n: i + 1 }))

const MONTH_ALT = MONTHS.flat().join('|')
const DATE_RES: [Kind, RegExp][] = [
  ['day', /(?<![\w.,])(\d{1,2})(?=(?:st|nd|rd|th|er)\b)(?:st|nd|rd|th|er)/g],
  ['day', new RegExp(`(?<=\\b(?:the|on) )(${ORDINALS.join('|')})(?=$|[.,;:!?)]| of\\b| (?:${MONTH_ALT})\\b)`, 'g')],
  ['day', /(?<=\b(?:le|au|du|el|al|dia) )(\d{1,2})(?![\w%]|[.,]\d| ?(?:%|percent|pour|por|h\b))/g],
  ['day', new RegExp(`(?<![\\w.,])(\\d{1,2})(?= (?:de |of )?(?:${MONTH_ALT})\\b)`, 'g')],
  ['day', new RegExp(`(?<=\\b(?:${MONTH_ALT}) )(\\d{1,2})(?![\\w%]|[.,]\\d)`, 'g')],
  ['month', new RegExp(`(?<![\\w-])(${MONTH_ALT})(?![\\w-])`, 'g')],
  ['weekday', new RegExp(`(?<![\\w-])(${WEEKDAYS.flat().join('|')})(?![\\w-])`, 'g')]
]
/** "may", "march" and "mars" are also ordinary words: they are months only where a date is being given. */
const DATE_CONTEXT =
  /(?:\b(?:in|of|to|until|till|by|from|for|before|after|early|late|mid|en|fin|debut|de|em)|\d(?:st|nd|rd|th)?) $/

/** "segunda" is also "second": a day only with a day's words around it. */
const SHORT_DAY = (before: string, after: string): boolean =>
  /\b(?:na|ate|da|de) $/.test(before) || /^(?: nao\b| que vem\b|[,.]? (?:na verdade|alias)\b)/.test(after)

const NOT_A_NOUN = new Set(
  words(
    'a an and or the to of in on at for is are was were be it that this i we you they he she not no yes so but if ' +
      'as by with from per about around over under more less than then now instead rather sorry actually de la le ' +
      'les un une et ou a au en y o e que se on il elle non pas mais por para com con percent pour cent'
  )
)

export function mentionsIn(text: string): Mention[] {
  const s = flat(text)
  const out: Mention[] = []
  const free = (start: number, end: number): boolean => out.every((m) => end <= m.start || start >= m.end)
  const add = (m: Mention): void => {
    if (free(m.start, m.end)) out.push({ ...m, raw: text.slice(m.start, m.end) })
  }
  for (const [kind, re] of DATE_RES) {
    for (const hit of s.matchAll(re)) {
      const raw = hit[1]
      const start = hit.index
      let key: number
      if (kind === 'month') {
        if (/^(may|march|mars)$/.test(raw) && !DATE_CONTEXT.test(s.slice(0, start))) continue
        key = MONTHS.findIndex((names) => names.includes(raw)) + 1
      } else if (
        /^(segunda|quarta|quinta|sexta)$/.test(raw) &&
        !SHORT_DAY(s.slice(0, start), s.slice(start + raw.length))
      )
        continue
      else if (kind === 'weekday') key = WEEKDAYS.findIndex((names) => names.includes(raw)) + 1
      else key = /^\d/.test(raw) ? parseInt(raw, 10) : (ORDINAL.find((o) => o.re.test(raw))?.n ?? 0)
      if (key) add({ kind, key, raw, start, end: hit.index + hit[0].length })
    }
  }
  let from = 0
  for (const n of extractNumerals(s)) {
    const at = s.indexOf(n.raw.toLowerCase().trim(), from)
    if (at < 0) continue
    const end = at + n.raw.trim().length
    from = end
    // The digits alone, so a currency sign before them stays when the value is replaced.
    const digits = /\d(?:[\d., \u202f]*\d)?/.exec(s.slice(at, end))
    const start = at + (digits?.index ?? 0)
    const value = digits?.[0] ?? n.raw.trim()
    const bare = digits ? extractNumerals(value)[0]?.value : undefined
    const after = s.slice(end)
    const noun = /^ ?([a-z][a-z-]{2,})/.exec(after)?.[1]?.replace(/s$/, '')
    let kind: Kind = 'num'
    if (n.unit === '%' || /^ ?(?:%|percent|per cent|pour cent|por ciento|por cento)/.test(after)) kind = 'percent'
    else if (n.unit) kind = 'money'
    else if (/^(19|20)\d\d$/.test(n.raw.trim())) continue
    else if (Math.abs(n.value) >= 1000 && (!noun || NOT_A_NOUN.has(noun))) kind = 'money'
    else if (noun && !NOT_A_NOUN.has(noun)) kind = 'count'
    add({
      kind,
      key: n.value,
      raw: value,
      start,
      end: start + value.length,
      scale: bare ? Math.round(Math.abs(n.value / bare)) : 1,
      noun: kind === 'count' ? noun : undefined
    })
  }
  return out.sort((a, b) => a.start - b.start)
}

/** Words that may stand between a correction word and the new value. */
const FILLER = new Set(
  words(
    'the a an it its is that thats make be will should i mean meant to say on in at of le la les au en ce cest sera ' +
      'ah oh el o de es e sera seria wait no non nao sorry pardon perdon desculpa end fin final early late mid ' +
      'its be rather actually finalement plutot s c t ll d re sont son sao are del se ils seront van ser'
  )
)
const onlyFiller = (s: string, max = 5): boolean => {
  const w = s.split(/[^a-z]+/).filter(Boolean)
  return w.length <= max && w.every((x) => FILLER.has(x))
}

/** A correction word. "no" alone counts only as an interjection, set off by punctuation on both sides. */
const MARKER =
  /\b(?:sorry|i mean|actually|scratch that|make that|correction|my mistake|i misspoke|rather|pardon|desole|je veux dire|en fait|plutot|je me suis trompee?|j'ai confondu|perdon|mejor dicho|en realidad|quiero decir|corrijo|desculpa|alias|na verdade|quero dizer|corrigindo|rectification|je rectifie|je reviens sur|i misread|i was wrong|i got that wrong|me equivoque|me he equivocado|me enganei|wait|attendez|attends|hold on|espera|perai)\b|(?<=^|[.!?,;:…\u2014–-] ?|\b(?:ah|oh|wait|euh|um) )(?:no|non|nao)(?= ?[,.…\u2014–:!-]| wait\b)/g
/** Says outright that what follows replaces something said before, however far back. */
const OUTRIGHT =
  /\b(?:correction|rectification|je rectifie|je reviens sur|i misspoke|i misread|i was wrong|i got that wrong|scratch that|my mistake|je me suis trompee?|me equivoque|me he equivocado|me enganei|corrijo|corrigindo)\b/
const NEGATOR = /\b(?:not|pas|non pas|no|nao|rather than|instead of|au lieu d[e']|plutot que|en vez de|em vez de)\b/g
/** Gives back the value being corrected ("I said 20 percent, it's 15"). */
const SAID_BEFORE = /\b(?:i said|j'ai dit|j'avais dit|dije|disse)\b/
/** A value refused outright: after it ("June is too tight"), or before it ("it can't be the 5th"). */
const REFUSED_AFTER =
  /^[ a-z']{0,12}?[ ,]*(?:is too (?:tight|early|soon|late)|won't work|doesn't work|can't work|ne tient pas|ca ne (?:tient|marche|va) pas|no puede ser|nao da|nao pode ser|is not possible|is a holiday)\b/
const REFUSED_BEFORE =
  /\b(?:can't be|cannot be|won't be|ne peut pas etre|ca ne peut pas etre|no puede ser|nao pode ser)\b[ a-z]{0,8}$/
const PREFERRED = /\b(?:plutot|rather|mejor|melhor)\b/
/** Said after the new value: "on en a 9 en realite". */
const TRAILING = /^(?: [a-z]+)?,? (?:en realite|en fait|in fact|actually|na verdade|en realidad)\b/
/** Announces a change of plan rather than a slip: enough to doubt the earlier value, rarely to replace it. */
const CHANGE =
  /\b(?:make (?:it|that)|hang on|on second thought|push(?:ing|ed)?|mov(?:e|ing|ed)|instead|finalement|disons|se corre|se pasa|fica para)\b/g

/** What may sit between a value and the words that refuse or replace it: its unit, noun or month. */
const UNIT = `(?: ?%| percent| pour cent| por ciento| por cento|(?: of| de)? (?:${MONTH_ALT})| [a-z]+)?`

const MOVE =
  /\b(?:move[ds]?|moving|push(?:ed|es)?|shift(?:ed|s)?|postpone[ds]?|slip(?:ped|s)?|delay(?:ed|s)?|decal\w+|repouss\w+|reporte\w*|aplaz\w+|movem\w+|movid\w+|pospon\w+|adia\w+|mudam\w+|mudou|passe\w*)\b/

const TAKEOVER =
  /(?:\b(?:[Aa]ctually|[Oo]n second thought|[Nn]o|[Ss]orry|[Ff]inally|[Ee]n fait|[Nn]on|[Ff]inalement|[Nn]a verdade|[Aa]li[aá]s|[Ee]n realidad|[Mm]ejor)\b[ ,:.…-]{1,3}(?:(?:a|o|la|el) )?)(\p{Lu}[\p{L}'-]+)(?= (?:will|is going to|is \p{Ll}+ing (?:it|that)|va|vai|se charge|s'en charge|s'en occupe|se encarga|se ocupa)\b|'ll\b)|(\p{Lu}[\p{L}'-]+)(?='ll [^.]*\binstead\b| will [^.]*\binstead\b| will take (?:that|it|this)(?: one)? over\b| s'en (?:charge|occupera) a ma place\b| lo hara en mi lugar\b| vai fazer no meu lugar\b)/gu

const REVERSAL =
  /\b(?:on hold|called off|cancell?(?:ed|ing)?|not approved|we're not going ahead|not going ahead|let's not go ahead|won't go ahead|hold off|withdraw(?:ing|n|s)?|put that off|take that back|changed (?:my|our) minds?|en attente|on annule|annulee?|suspendue?|finalement non|finalement on ne|on revient sur|en pausa|queda suspendid[oa]|cancelamos|se cancela|al final no|em pausa|em espera|suspens[oa]|no fim nao|adiad[oa])\b/
const APPROVAL =
  /\b(?:approved?|approval|agreed?|decided?|decision|go ahead|going ahead|signed off|green light|valide[es]?|approuvee?|decidee?|d'accord|aprobad[oa]|acordad[oa]|decidid[oa]|aprovad[oa]|fechado|combinado)\b/
const CONDITIONAL = /\b(?:if|unless|si|sauf|salvo|caso)\b|\?/
const FIRST_PERSON = /\b(?:i'd|i'll|i will|i can|i'm going to|i shall|je|j'|moi|yo|voy a|te envio|eu|vou)\b/

const STOP = new Set([
  ...NOT_A_NOUN,
  ...words(
    'will would should could have has had been being its our your their there here them then also just still very ' +
      'est sont pour dans avec sur une des aux nous vous ils elles cette comme plus bien tout fait sera ' +
      'que los las una del para esta este como pero mas muy nao uma dos das com esta isso ' +
      'actually sorry instead after all again hold off'
  )
])
const MONTH_WORDS = new Set(MONTHS.flat())
const contentWords = (text: string): string[] => [
  ...new Set(
    fold(text)
      .split(/[^a-z]+/)
      .filter((w) => w.length > 2 && !STOP.has(w) && !APPROVAL.test(w) && !MONTH_WORDS.has(w))
      .map((w) => w.replace(/s$/, ''))
  )
]

/** "You said the 5th": the value is being given back, not stated. */
const GIVEN_BACK = new RegExp(
  `${MARKER.source}|${SAID_BEFORE.source}|\\b(?:we said|you said|on a dit|vous avez dit)\\b`
)

/** An amount replaced by one written on another scale: "20k, sorry, 25" means 25k; anything less obvious is doubted. */
function scaled<T extends Mention>(old: Mention, next: T): { next: T; sure: boolean } {
  if (old.kind !== 'money' && next.kind !== 'money') return { next, sure: true }
  const [from, to] = [old.scale ?? 1, next.scale ?? 1]
  if (from > 1 && to === 1 && Math.abs(next.key) < 1000)
    return { next: { ...next, key: next.key * from, scale: from }, sure: true }
  return { next, sure: from === to && Math.abs(next.key) * 100 > Math.abs(old.key) }
}

/** "15 percent of users" is not the "20 percent" of something else. */
const ofWhat = (after: string): string | undefined =>
  /^(?: ?%| percent| per cent| pour cent)? (?:of|de|des) (?:the |les? |la )?([a-z]+)/.exec(after)?.[1]

/** The spoken lines; the whole text when it has no speaker labels. */
function spokenLines(preparedText: string): { who: string; text: string }[] {
  const said = [...preparedText.matchAll(/^\*\*\[[^\]]*\] ([^\n]*?):\*\* (.*)$/gm)].map((m) => ({
    who: m[1],
    text: m[2]
  }))
  if (said.length) return said
  return stripMeetingFrontmatter(preparedText)
    .split('\n')
    .filter((l) => l.trim())
    .map((text) => ({ who: '', text }))
}

interface Said extends Mention {
  line: number
  /** Offset in the whole spoken stream. */
  at: number
}

/** Array.findLast is ES2023; the main process compiles against ES2022. */
function lastWhere<T>(list: readonly T[], ok: (item: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (ok(list[i])) return list[i]
  return undefined
}

const sameKind = (old: Mention, next: Mention): boolean =>
  next.kind === 'num'
    ? old.kind !== 'weekday' && old.kind !== 'month'
    : old.kind === next.kind && (old.kind !== 'count' || old.noun === next.noun)

/** The last reading. One meeting is checked several times in a row, and reading a long one is slow. */
let last: { text: string; people: string; reading: Reading } | undefined

export function findCorrections(preparedText: string, people: string[] = []): Reading {
  return allAtOnce(readingSteps(preparedText, people))
}

export function* readingSteps(preparedText: string, people: string[] = []): Steps<Reading> {
  const key = people.join('\n')
  // A caller with no names reads only corrections, which do not depend on them.
  if (last && last.text === preparedText && (!people.length || last.people === key)) return last.reading
  const reading = yield* read(preparedText, people)
  last = { text: preparedText, people: key, reading }
  return reading
}

function* read(preparedText: string, people: string[]): Steps<Reading> {
  // Each fact is compared with each correction: the words of a sentence are worked out once.
  const known = new Map<string, string[]>()
  const content = (text: string): string[] => {
    let found = known.get(text)
    if (!found) known.set(text, (found = contentWords(text)))
    return found
  }
  const spoken = spokenLines(preparedText)
  const lines = spoken.map((l) => l.text)
  const starts: number[] = []
  let stream = ''
  for (const text of lines) {
    starts.push(stream.length)
    stream += `${text} `
  }
  const s = flat(stream)
  const lineAt = (at: number): number => starts.filter((start) => start <= at).length - 1
  const all: Said[] = []
  for (const [line, text] of lines.entries()) {
    for (const m of mentionsIn(text)) all.push({ ...m, line, at: starts[line] + m.start })
    yield
  }
  // Sentence ends once, not once per value: a long meeting holds thousands of both.
  const breaks = [...s.matchAll(/[.!?](?= |$)/g)].map((m) => m.index + 1)
  const sentenceOf = (at: number): string => {
    let low = 0
    let high = breaks.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (breaks[mid] <= at) low = mid + 1
      else high = mid
    }
    return s.slice(low ? breaks[low - 1] : 0, breaks[low] ?? s.length).trim()
  }

  const corrections: Correction[] = []
  /** Where a value was first said before this line, when the old one is only being repeated to correct it. */
  const earlier = (m: Said): Said | undefined =>
    lastWhere(all, (e) => e.line < m.line && e.kind === m.kind && e.key === m.key && e.noun === m.noun)
  /** The first statement of a value said again on the correction's own line, when it is the same thing. */
  const original = (said: Said): Said => {
    const first = earlier(said)
    if (!first) return said
    const lead = s.slice(breaks.filter((b) => b <= said.at).pop() ?? 0, said.at)
    const before = content(sentenceOf(first.at))
    const now = content(sentenceOf(said.at))
    // "The launch is on the 5th. ... The audit is on the 5th, no, the 12th" is about the audit only.
    return GIVEN_BACK.test(lead) || now.every((w) => before.includes(w)) ? first : said
  }
  const add = (said: Said, later: Said, clear: boolean): void => {
    const old = said.line === later.line ? original(said) : said
    const { next, sure } = scaled(old, later)
    const of = next.kind === 'percent' ? ofWhat(s.slice(end(later))) : undefined
    const certain = clear && sure && (!of || of === ofWhat(s.slice(end(old))))
    // Two numbers that count nothing in particular are not known to be about the same thing.
    if ((old.key === next.key && old.kind === next.kind) || (old.kind === 'num' && next.kind === 'num')) return
    if (corrections.some((c) => c.oldLine === old.line && c.old.key === old.key && c.next.key === next.key)) return
    const value = next.kind === 'num' ? { ...next, kind: old.kind, noun: old.noun } : next
    corrections.push({ old, next: value, oldLine: old.line, line: next.line, oldText: sentenceOf(old.at), certain })
  }
  const lastBefore = (at: number, next: Said, reach: number): Said | undefined =>
    lastWhere(
      all,
      (m) => m.at < at && at - m.at <= reach && (reach > 200 || m.line >= next.line - 2) && sameKind(m, next)
    )
  const end = (m: Said): number => m.at + m.end - m.start

  const sameSpeaker = (a: Said, b: Said): boolean => spoken[a.line].who === spoken[b.line].who
  /** The next different value of the same kind, close by. */
  const replacement = (old: Said, reach: number): Said | undefined =>
    all.find((m) => m.at > old.at && m.at - old.at <= reach && m.key !== old.key && sameKind(old, m))
  for (const hit of s.matchAll(MARKER)) {
    yield
    const after = hit.index + hit[0].length
    const next = all.find((m) => m.at >= after)
    if (!next || next.at - after > 80) continue
    const outright = OUTRIGHT.test(s.slice(Math.max(0, hit.index - 40), after))
    // "Wait, the 3rd is a Sunday, make it the 5th": the old value comes back first.
    const repeated = earlier(next)
    const later = repeated && replacement(next, 160)
    if (later) add(next, later, sameSpeaker(next, later))
    if (!outright && !onlyFiller(s.slice(after, next.at))) continue
    const old = lastBefore(hit.index, next, outright ? 4000 : 200)
    // Said by someone else, a new value is a disagreement or an answer, not a correction of one's own words.
    if (old) add(old, next, outright || sameSpeaker(old, next))
  }
  for (const hit of s.matchAll(CHANGE)) {
    yield
    const line = lineAt(hit.index)
    // "make it the 16th" points forward, "Friday instead" backwards.
    const next =
      all.find((m) => m.line === line && m.at > hit.index && m.at - hit.index < 60) ??
      lastWhere(all, (m) => m.line === line && m.at < hit.index && hit.index - end(m) < 3)
    if (!next) continue
    const about = content(sentenceOf(next.at))
    const old = lastWhere(
      all,
      (m) =>
        m.line < next.line &&
        next.line - m.line <= 10 &&
        m.key !== next.key &&
        sameKind(m, next) &&
        (next.line - m.line <= 2 || content(sentenceOf(m.at)).some((w) => about.includes(w)))
    )
    if (old) add(old, next, /^make |^instead/.test(hit[0]) && next.line - old.line <= 2 && sameSpeaker(old, next))
  }
  for (const old of all) {
    yield
    const lead = s.slice(Math.max(0, old.at - 30), old.at)
    const rest = s.slice(end(old), end(old) + 60)
    if (SAID_BEFORE.test(lead) && earlier(old)) {
      const next = replacement(old, 160)
      if (next) add(old, next, true)
    }
    if (REFUSED_AFTER.test(rest) || REFUSED_BEFORE.test(lead)) {
      const next = replacement(old, 200)
      if (next) add(old, next, sameSpeaker(old, next))
    }
    // "plutot un samedi que le vendredi"
    if (PREFERRED.test(lead)) {
      const other = all.find((m) => m.at > old.at && m.at - end(old) < 20 && m.key !== old.key && sameKind(old, m))
      if (other && /\b(?:que|than)\b/.test(s.slice(end(old), other.at))) add(other, old, true)
    }
    if (TRAILING.test(rest)) {
      const sentence = sentenceOf(old.at)
      const before = lastWhere(
        all,
        (m) => m.line < old.line && m.key !== old.key && sameKind(m, old) && !!m.noun && sentence.includes(m.noun)
      )
      if (before) add(before, old, sameSpeaker(before, old))
    }
  }
  for (const hit of s.matchAll(NEGATOR)) {
    yield
    const after = hit.index + hit[0].length
    const refused = all.find((m) => m.at >= after)
    if (!refused || !onlyFiller(s.slice(after, refused.at), 3)) continue
    // "X, not Y", "not Y, X" or "not Y ... it will be X": the two values stand side by side.
    const near = all.filter((m) => m !== refused && sameKind(refused, m) && m.key !== refused.key)
    const beside = new RegExp(`^${UNIT}[ ,;:…\u2014–-]{0,3}$`)
    const before = lastWhere(near, (m) => end(m) <= hit.index && beside.test(s.slice(end(m), hit.index)))
    const later = near.find(
      (m) =>
        m.at > refused.at &&
        m.at - refused.at < 120 &&
        new RegExp(
          `(^${UNIT}[,;:…\u2014–-] ?(?:but |mais |c'est |it's |sino |sao |son )?(?:the |le |la |el |en |in |on )?$)|\\b(?:sera|will be|it's|it is|c'est|es|e|sao|son)\\b (?:the |le |la |el |en |in |on )?$`
        ).test(s.slice(end(refused), m.at))
    )
    const next = before ?? later
    if (next) add(refused, next, true)
  }
  for (let i = 0; i + 1 < all.length; i++) {
    const [old, next] = [all[i], all[i + 1]]
    if (next.line !== old.line || !sameKind(old, next)) continue
    const lead = s.slice(Math.max(0, old.at - 80), old.at)
    if (!MOVE.test(lead) || !/\b(?:from|de|del|da|do)\b[ a-z']{0,8}$/.test(lead)) continue
    if (/^[a-z]{0,2} (?:to|a|au|al|para|jusqu'au?)\b[ a-z']{0,10}$/.test(s.slice(end(old), next.at)))
      add(old, next, true)
  }
  // No correction word at all: the same sentence said again with another value. Never settled, only flagged.
  // One reading per sentence: a long meeting has many values in each.
  const bySentence = new Map<string, string[]>()
  const about: string[][] = []
  for (const m of all) {
    const sentence = sentenceOf(m.at)
    let found = bySentence.get(sentence)
    if (!found) bySentence.set(sentence, (found = content(sentence)))
    about.push(found)
    yield
  }
  for (const [i, next] of all.entries()) {
    yield
    if (next.kind === 'num' || about[i].length < 2) continue
    for (let j = i - 1; j >= 0; j--) {
      const m = all[j]
      if (m.line >= next.line || m.key === next.key || !sameKind(m, next)) continue
      // Sentences of too different a size cannot reach the share below: skip the word by word comparison.
      const few = Math.min(about[j].length, about[i].length)
      if (few < 0.75 * Math.max(about[j].length, about[i].length)) continue
      const shared = about[j].filter((w) => about[i].includes(w)).length
      if (shared >= 2 && shared / new Set([...about[j], ...about[i]]).size >= 0.75) {
        add(m, next, false)
        break
      }
    }
  }

  const takeovers: Reading['takeovers'] = []
  for (const [line, text] of lines.entries()) {
    yield
    for (const hit of text.replace(/’/g, "'").matchAll(TAKEOVER)) {
      const name = hit[1] ?? hit[2]
      const rest = text.slice(hit.index + hit[0].length).split(/[.!?,;]/)[0]
      const object = content(
        rest.replace(/^(?:'ll| will| is going to| is \p{Ll}+ing| va| vai)(?![\p{L}])/u, '')
      ).filter((w) => !/^(do|doe|it|that|take|one|over|instead|fai|faire|charge|occupe|encarga|fazer)$/.test(w))
      if (!STOP.has(fold(name))) takeovers.push({ line, name, object })
    }
  }
  const reversals: Reading['reversals'] = []
  for (const [line, text] of lines.entries()) {
    yield
    for (const sentence of fold(text).split(/(?<=[.!?]) /))
      if (REVERSAL.test(sentence) && !CONDITIONAL.test(sentence)) reversals.push({ line, text: sentence })
  }

  const labelled = spoken.map((l) => /\(([^)]+)\)$/.exec(l.who)?.[1] ?? '').filter(Boolean)
  const full = [...new Set(people)]
  const names = [...full, ...new Set(labelled.filter((n) => !full.some((f) => fold(f).includes(fold(n)))))]
  return {
    lines,
    names,
    corrections: corrections.sort((a, b) => a.line - b.line),
    takeovers,
    reversals,
    content,
    isApproval: (text) => APPROVAL.test(fold(text)),
    isReversal: (text) => REVERSAL.test(fold(text)),
    isFirstPerson: (text) => FIRST_PERSON.test(fold(text))
  }
}
