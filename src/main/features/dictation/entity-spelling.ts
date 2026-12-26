/**
 * V5: Screen-Name Phonetic Spelling Repair and Learned Casing Restoration. Pure.
 *
 * - `repairScreenNameSpelling`: aligns spoken name spellings with up to 6 visible
 *   on-screen names using phonetic sound keys, Levenshtein bounds, single-match
 *   disambiguation, surname consistency verification, and a 12-replacement cap.
 * - `applyLearnedCasing`: restores learned casing longest-key-first across word
 *   boundaries while skipping domains, emails, URLs, `@handles`, and never
 *   lowercasing sentence-initial words.
 */

export interface ScreenNameSpellingOptions {
  /** Maximum visible people allowed before the crowded-screen gate disables repair (default: 6). */
  readonly maxVisiblePeople?: number
  /** Maximum replacements performed in one pass (default: 12). */
  readonly maxReplacements?: number
}

interface ParsedPerson {
  readonly first: string
  readonly last: string | null
  readonly parts: readonly string[]
}

interface Span {
  readonly start: number
  readonly end: number
}

const COMMON_WORDS: ReadonlySet<string> = new Set([
  'that',
  'this',
  'with',
  'from',
  'have',
  'been',
  'were',
  'they',
  'them',
  'then',
  'than',
  'when',
  'what',
  'where',
  'which',
  'while',
  'will',
  'would',
  'could',
  'should',
  'about',
  'after',
  'other',
  'their',
  'there',
  'these',
  'those',
  'first',
  'great',
  'small',
  'short',
  'right',
  'light',
  'night',
  'might',
  'sight',
  'fight',
  'tight',
  'clean',
  'clear',
  'close',
  'check',
  'chief',
  'chain',
  'chair',
  'chart',
  'cheap',
  'chest',
  'child',
  'share',
  'sharp',
  'sheet',
  'shelf',
  'shell',
  'shift',
  'shine',
  'shirt',
  'shock',
  'shoot',
  'shore',
  'shown',
  'shows',
  'seen',
  'seem',
  'send',
  'sent',
  'soon',
  'some',
  'same',
  'said',
  'save',
  'sale',
  'safe',
  'sign',
  'site',
  'size',
  'side',
  'line',
  'like',
  'live',
  'life',
  'list',
  'last',
  'late',
  'lead',
  'left',
  'less',
  'long',
  'look',
  'call',
  'came',
  'come',
  'case',
  'care',
  'card',
  'chat',
  'chef',
  'code',
  'cold',
  'cost',
  'cool',
  'copy',
  'core',
  'crew',
  'date',
  'data',
  'days',
  'deal',
  'deep',
  'desk',
  'does',
  'done',
  'door',
  'down',
  'draw',
  'drop',
  'each',
  'east',
  'easy',
  'edge',
  'else',
  'even',
  'ever',
  'face',
  'fact',
  'fail',
  'fair',
  'fall',
  'fast',
  'feel',
  'file',
  'fill',
  'film',
  'find',
  'fine',
  'fire',
  'firm',
  'five',
  'flow',
  'food',
  'foot',
  'form',
  'four',
  'free',
  'full',
  'fund',
  'game',
  'gave',
  'gear',
  'gift',
  'girl',
  'give',
  'glad',
  'glow',
  'goal',
  'goes',
  'gold',
  'good',
  'grow',
  'half',
  'hall',
  'hand',
  'hang',
  'hard',
  'head',
  'hear',
  'heat',
  'held',
  'help',
  'here',
  'high',
  'hill',
  'hire',
  'hold',
  'hole',
  'home',
  'hope',
  'host',
  'hour',
  'huge',
  'idea',
  'into',
  'item',
  'join',
  'just',
  'keep',
  'kept',
  'kind',
  'king',
  'knew',
  'know',
  'lack',
  'land',
  'lane',
  'make',
  'mail',
  'main',
  'many',
  'mark',
  'mass',
  'mean',
  'meet',
  'menu',
  'mile',
  'mind',
  'mine',
  'miss',
  'mode',
  'more',
  'most',
  'move',
  'much',
  'must',
  'name',
  'near',
  'need',
  'news',
  'next',
  'nice',
  'nine',
  'node',
  'none',
  'note',
  'once',
  'only',
  'onto',
  'open',
  'over',
  'pace',
  'pack',
  'page',
  'paid',
  'pain',
  'pair',
  'park',
  'part',
  'pass',
  'past',
  'path',
  'peak',
  'pick',
  'pile',
  'plan',
  'play',
  'plot',
  'plus',
  'poll',
  'pool',
  'poor',
  'port',
  'post',
  'pull',
  'pure',
  'push',
  'quit',
  'race',
  'rain',
  'rank',
  'rare',
  'rate',
  'read',
  'real',
  'rear',
  'rest',
  'rich',
  'ride',
  'ring',
  'rise',
  'risk',
  'road',
  'rock',
  'role',
  'roll',
  'roof',
  'room',
  'root',
  'rule',
  'rush',
  'seek',
  'self',
  'sell',
  'ship',
  'shop',
  'show',
  'shut',
  'sick',
  'slow',
  'snow',
  'soft',
  'soil',
  'sold',
  'sole',
  'solo',
  'song',
  'sort',
  'soul',
  'spot',
  'star',
  'stay',
  'step',
  'stop',
  'such',
  'suit',
  'sure',
  'sync',
  'take',
  'talk',
  'tall',
  'tape',
  'task',
  'team',
  'tear',
  'tech',
  'tell',
  'tend',
  'term',
  'test',
  'text',
  'time',
  'tiny',
  'told',
  'tone',
  'took',
  'tool',
  'tour',
  'town',
  'tree',
  'trip',
  'true',
  'turn',
  'type',
  'unit',
  'upon',
  'used',
  'user',
  'vast',
  'very',
  'view',
  'vote',
  'wage',
  'wait',
  'wake',
  'walk',
  'wall',
  'want',
  'ward',
  'warm',
  'warn',
  'wash',
  'wave',
  'ways',
  'weak',
  'wear',
  'week',
  'well',
  'went',
  'west',
  'wide',
  'wife',
  'wild',
  'wind',
  'wine',
  'wing',
  'wire',
  'wise',
  'wish',
  'wood',
  'word',
  'wore',
  'work',
  'worm',
  'worn',
  'wrap',
  'yard',
  'yeah',
  'year',
  'your',
  'zero',
  'zone'
])

const NON_SURNAME_CAPITALIZED: ReadonlySet<string> = new Set([
  'i',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'q1',
  'q2',
  'q3',
  'q4'
])

const PROTECTED_CASING_PATTERNS: readonly RegExp[] = [
  /https?:\/\/[^\s<>)"']+/gi,
  /mailto:[^\s<>)"']+/gi,
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu,
  /(?<![\p{L}\p{N}_])@[\p{L}\p{N}._-]+/giu,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi
]

const WORD_TOKEN_RE = /[\p{L}][\p{L}\p{M}'’\-]*/gu

/** Folds diacritics and strips non-ASCII letters for phonetic comparison. */
function foldLetters(word: string): string {
  return word
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
}

/** Primary phonetic key: diacritic folding, ph->f, ck->k, th->t, qu->kw, soft c->s, silent h, y->i, z->s, v->f, trailing ie/ei->i. */
export function soundKey(word: string): string {
  let s = foldLetters(word)
  if (!s) return ''
  s = s.replace(/ph/g, 'f')
  s = s.replace(/ck/g, 'k')
  s = s.replace(/th/g, 't')
  s = s.replace(/qu/g, 'kw')
  s = s.replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
  s = s.replace(/h/g, '')
  s = s.replace(/y/g, 'i')
  s = s.replace(/z/g, 's')
  s = s.replace(/v/g, 'f')
  s = s.replace(/(?:ie|ei)$/, 'i')
  s = s.replace(/(.)\1+/g, '$1')
  return s
}

/** Extended phonetic skeleton for 4+ char non-common name variants (Sean/Shawn, Geoff/Jeff, Kylie/Kailee). */
function extendedSoundKey(word: string): string {
  let s = foldLetters(word)
  if (!s) return ''
  s = s.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/th/g, 't').replace(/qu/g, 'kw')
  s = s
    .replace(/^(?:kn|gn)/, 'n')
    .replace(/^wr/, 'r')
    .replace(/x/g, 'ks')
  s = s.replace(/g(?=[eiy])/g, 'j')
  s = s.replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
  s = s.replace(/h/g, '').replace(/y/g, 'i').replace(/z/g, 's').replace(/v/g, 'f')
  s = s.replace(/(?:ie|ei)$/, 'i')
  s = s.charAt(0) + s.slice(1).replace(/[aeiouw]/g, '')
  s = s.replace(/(.)\1+/g, '$1')
  return s
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  const prev = new Array<number>(b.length + 1)
  const curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j += 1) prev[j] = j
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min((prev[j] as number) + 1, (curr[j - 1] as number) + 1, (prev[j - 1] as number) + cost)
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j] as number
  }
  return prev[b.length] as number
}

function isPhoneticNameMatch(spoken: string, target: string): boolean {
  const spokenFold = foldLetters(spoken)
  const targetFold = foldLetters(target)
  if (spokenFold.length < 3 || targetFold.length < 3) return false
  if (spoken === target) return false

  const dist = levenshtein(spokenFold, targetFold)
  if (soundKey(spoken) === soundKey(target) && dist <= 2) {
    return !COMMON_WORDS.has(spokenFold) || /^\p{Lu}/u.test(spoken)
  }

  if (
    spokenFold.length >= 4 &&
    targetFold.length >= 4 &&
    !COMMON_WORDS.has(spokenFold) &&
    extendedSoundKey(spoken) === extendedSoundKey(target) &&
    dist <= 4
  ) {
    return true
  }

  return false
}

function parseVisiblePeople(visibleNames: readonly string[]): ParsedPerson[] {
  const seen = new Set<string>()
  const people: ParsedPerson[] = []
  for (const raw of visibleNames) {
    const cleaned = raw.trim().replace(/\s+/g, ' ')
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const parts = cleaned.split(' ').filter((p) => foldLetters(p).length >= 2)
    if (parts.length === 0) continue
    people.push({
      first: parts[0] as string,
      last: parts.length > 1 ? (parts[parts.length - 1] as string) : null,
      parts
    })
  }
  return people
}

function surnameMatches(spokenSurname: string, targetSurname: string): boolean {
  return foldLetters(spokenSurname) === foldLetters(targetSurname) || isPhoneticNameMatch(spokenSurname, targetSurname)
}

/**
 * Repairs spoken name spellings against visible on-screen people with crowded-screen,
 * disambiguation, surname-consistency, and replacement-cap safety gates.
 */
export function repairScreenNameSpelling(
  text: string,
  visibleNames: readonly string[],
  options: ScreenNameSpellingOptions = {}
): string {
  if (!text || visibleNames.length === 0) return text

  const maxPeople = options.maxVisiblePeople ?? 6
  const maxReplacements = options.maxReplacements ?? 12
  const people = parseVisiblePeople(visibleNames)
  if (people.length === 0 || people.length > maxPeople) return text

  const protectedSpans = findProtectedSpans(text)
  const tokens: Array<{ word: string; start: number; end: number }> = []
  for (const match of text.matchAll(WORD_TOKEN_RE)) {
    const start = match.index ?? 0
    tokens.push({ word: match[0], start, end: start + match[0].length })
  }

  const edits: Array<{ start: number; end: number; replacement: string }> = []

  for (let i = 0; i < tokens.length && edits.length < maxReplacements; i += 1) {
    const tok = tokens[i] as { word: string; start: number; end: number }
    if (overlapsAny(tok.start, tok.end, protectedSpans)) continue

    const matchingTargets = new Set<string>()
    const matchingPeople: ParsedPerson[] = []
    let exactMatchPresent = false

    for (const person of people) {
      for (const part of person.parts) {
        if (tok.word === part) {
          exactMatchPresent = true
          break
        }
        if (isPhoneticNameMatch(tok.word, part)) {
          matchingTargets.add(part)
          matchingPeople.push(person)
        }
      }
      if (exactMatchPresent) break
    }

    if (exactMatchPresent || matchingTargets.size !== 1) continue

    const targetSpelling = [...matchingTargets][0] as string

    // Surname consistency check: if followed directly by a capitalized surname-like word,
    // require it to match at least one matching person's surname.
    const nextTok = tokens[i + 1]
    if (nextTok) {
      const gap = text.slice(tok.end, nextTok.start)
      const nextIsSurnameLike =
        /^[ \t]+$/.test(gap) &&
        /^\p{Lu}/u.test(nextTok.word) &&
        nextTok.word.toLowerCase() !== tok.word.toLowerCase() &&
        !NON_SURNAME_CAPITALIZED.has(nextTok.word.toLowerCase())

      if (nextIsSurnameLike) {
        const peopleWithMatchedFirst = matchingPeople.filter((p) => p.first === targetSpelling && p.last !== null)
        if (
          peopleWithMatchedFirst.length > 0 &&
          !peopleWithMatchedFirst.some((p) => surnameMatches(nextTok.word, p.last as string))
        ) {
          continue
        }
      }
    }

    edits.push({ start: tok.start, end: tok.end, replacement: targetSpelling })
  }

  if (edits.length === 0) return text
  let out = ''
  let cursor = 0
  for (const edit of edits) {
    out += text.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  out += text.slice(cursor)
  return out
}

function findProtectedSpans(text: string): Span[] {
  const spans: Span[] = []
  for (const pattern of PROTECTED_CASING_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      spans.push({ start, end: start + match[0].length })
    }
  }
  return spans
}

function overlapsAny(start: number, end: number, spans: readonly Span[]): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) return true
  }
  return false
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildAccentFlexiblePattern(term: string): RegExp {
  let body = ''
  for (const ch of term) {
    const folded = ch.normalize('NFD').replace(/\p{M}+/gu, '')
    if (folded !== ch && /^[a-zA-Z]$/.test(folded)) {
      body += `(?:${escapeRegExp(ch)}|${escapeRegExp(folded)})`
    } else {
      body += escapeRegExp(ch)
    }
  }
  return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'giu')
}

function isSentenceInitial(text: string, offset: number): boolean {
  const before = text.slice(0, offset)
  return offset === 0 || /(?:^|[.!?]\s+|\n(?:- )?)[("'\u201C\u2018]*$/.test(before)
}

/**
 * Restores learned term casing longest-key-first across word boundaries, skipping
 * domains, emails, URLs, and `@handles`, and never lowercasing sentence-initial words.
 */
export function applyLearnedCasing(text: string, learnedTerms: readonly string[]): string {
  if (!text || learnedTerms.length === 0) return text

  const terms = [...new Set(learnedTerms.map((t) => t.trim()).filter((t) => t.length > 0))].sort(
    (a, b) => b.length - a.length
  )
  if (terms.length === 0) return text

  const protectedSpans = findProtectedSpans(text)
  const chosen: Array<{ start: number; end: number; replacement: string }> = []

  for (const term of terms) {
    const pattern = buildAccentFlexiblePattern(term)
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      const matched = match[0]
      const end = start + matched.length
      if (overlapsAny(start, end, protectedSpans)) continue
      if (overlapsAny(start, end, chosen)) continue
      if (matched === term) {
        chosen.push({ start, end, replacement: matched })
        continue
      }
      // Never lowercase a sentence-initial capitalized word.
      if (isSentenceInitial(text, start) && /^\p{Lu}/u.test(matched) && /^\p{Ll}/u.test(term)) {
        continue
      }
      chosen.push({ start, end, replacement: term })
    }
  }

  if (chosen.length === 0) return text
  chosen.sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const item of chosen) {
    out += text.slice(cursor, item.start) + item.replacement
    cursor = item.end
  }
  out += text.slice(cursor)
  return out
}
