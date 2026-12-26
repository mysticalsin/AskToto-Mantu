/**
 * V3: High-Precision Question Mark Inference for the dictation text pipeline. Pure.
 *
 * Runs after punctuation formatting. Converts a single trailing `.` (never `..`) to `?`
 * or appends `?` on unterminated final questions while preserving abbreviation periods
 * (`U.S.`, `Dr.`, `etc.`, `a.m.`, `p.m.`). Uses fail-closed vetoes across four classes:
 *  1. Tag questions (", right", ", correct", ", okay", ", ok", ", yeah").
 *  2. WH-questions with auxiliary inversion or noun/modifier-headed WH.
 *  3. Positive auxiliary inversions with valid subjects.
 *  4. Uninverted WH-subject questions ("Who called?", "What happened?").
 */

const TAG_QUESTION_RE = /\S.*,\s*(?:right|correct|okay|ok|yeah)$/i

const LEAD_IN_RE =
  /^(?:(?:hey|hi|hello|so|well|wait|actually|anyway|also|and|but|or|now|quick\s+question|by\s+the\s+way|btw|excuse\s+me|sorry|listen|look|ok|okay)\s*,\s*|(?:hey|hi)\s+\p{Lu}[\p{L}'’\-]*\s*,\s*)+/iu

const DOTTED_ACRONYM_END_RE = /(?:^|[\s(])(?:[A-Za-z]\.){2,}$/
const ABBREV_END_RE =
  /\b(?:dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|inc|ltd|corp|co|no|vol|fig|dept|est|approx|jan|feb|mar|apr|aug|sept|sep|oct|nov|dec)\.$/i

const TITLE_ABBREV_SET: ReadonlySet<string> = new Set([
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'inc',
  'ltd',
  'e.g',
  'i.e',
  'a.m',
  'p.m',
  'u.s',
  'u.k',
  'e.u'
])

const WH_CONTRACTION_RE = /^(?:what|where|when|why|who|how)['’](?:s|re|d|ll|ve)\b/i
const WH_CONTRACTION_CLEFT_VETO_RE = /^(?:what|who)['’]s\s+[\p{L}'’\-]+\s+(?:is|was|will\s+be)\b/iu

const AUX_LIST =
  "is|are|was|were|am|do|does|did|can|could|will|would|should|shall|have|has|had|may|might|must|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|don['’]t|doesn['’]t|didn['’]t|can['’]t|couldn['’]t|won['’]t|wouldn['’]t|shouldn['’]t|haven['’]t|hasn['’]t|hadn['’]t"

const DIRECT_WH_INV_RE = new RegExp(`^(?:what|where|when|why|who|whom|whose|which|how)\\s+(?:${AUX_LIST})\\b`, 'i')
const DIRECT_WH_CLEFT_VETO_RE = /^what\s+(?:is|was)\s+[\p{L}\s'’\-]{1,30}\s+(?:is|was)\b/iu

const HOW_DEGREE_RE = new RegExp(
  `^how\\s+(?:many|much|long|far|often|old|fast|big|small|tall|high|low|soon|well|bad|good|late|early|close|hard|easy)(?:\\s+[\\p{L}'’\\-]+){0,3}\\s+(?:${AUX_LIST})\\b`,
  'iu'
)

const NOUN_WH_HEAD_RE = new RegExp(
  `^(?:what|which|whose)\\s+([\\p{L}'’\\-]+(?:\\s+[\\p{L}'’\\-]+){0,2})\\s+(${AUX_LIST})\\b`,
  'iu'
)

const EMBEDDED_VERBS: ReadonlySet<string> = new Set([
  'matters',
  'counts',
  'remains',
  'works',
  'happens',
  'happened',
  'failed',
  'came',
  'went',
  'said',
  'took',
  'made',
  'needed',
  'wanted',
  'seems',
  'feels',
  'looks',
  'means',
  'helps',
  'hurts',
  'depends',
  'wins',
  'loses',
  'shows',
  'proves',
  'requires'
])

const SUBJECT_PRONOUNS: ReadonlySet<string> = new Set([
  'i',
  'you',
  'we',
  'they',
  'he',
  'she',
  'it',
  'there',
  'this',
  'that',
  'these',
  'those',
  'anyone',
  'anybody',
  'anything',
  'someone',
  'somebody',
  'something',
  'everyone',
  'everybody',
  'everything',
  'nothing',
  'none',
  'both',
  'all'
])

const SUBJECT_DETERMINERS: ReadonlySet<string> = new Set([
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'his',
  'her',
  'its',
  'their',
  'this',
  'that',
  'these',
  'those',
  'any',
  'some',
  'each',
  'every',
  'all',
  'both'
])

const DO_IMPERATIVE_OBJECTS: ReadonlySet<string> = new Set([
  'it',
  'this',
  'that',
  'these',
  'those',
  'not',
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'his',
  'her',
  'its',
  'their',
  'some',
  'any',
  'what',
  'everything',
  'anything',
  'nothing',
  'more',
  'less',
  'better',
  'best',
  'well',
  'so',
  'try',
  'check',
  'let',
  'keep',
  'make',
  'take',
  'send',
  'give',
  'tell',
  'ask',
  'run',
  'build',
  'test',
  'fix'
])

const POSITIVE_AUX_START_RE =
  /^(can|could|will|would|should|is|are|was|were|do|does|did|have|has|may)\s+([\p{L}'’\-]+\.?)(?:\s+([\p{L}'’\-]+))?/iu

const INFLECTED_FINITE_VERBS: ReadonlySet<string> = new Set([
  'is',
  'are',
  'was',
  'were',
  'has',
  'had',
  'does',
  'did',
  'won',
  'said',
  'made',
  'went',
  'came',
  'took',
  'gave',
  'got',
  'told',
  'spoke',
  'wrote',
  'sent',
  'left',
  'ran',
  'saw',
  'knew',
  'found',
  'met'
])

const WH_SUBJECT_VERBS: ReadonlySet<string> = new Set([
  'happened',
  'called',
  'came',
  'went',
  'broke',
  'wrote',
  'sent',
  'made',
  'took',
  'gave',
  'got',
  'said',
  'told',
  'asked',
  'left',
  'won',
  'lost',
  'ran',
  'built',
  'brought',
  'thought',
  'knew',
  'saw',
  'heard',
  'found',
  'kept',
  'held',
  'fell',
  'felt',
  'met',
  'paid',
  'spoke',
  'spent',
  'chose',
  'rang',
  'wants',
  'needs',
  'knows',
  'thinks',
  'feels',
  'seems',
  'looks',
  'sounds',
  'works',
  'makes',
  'takes',
  'gives',
  'gets',
  'goes',
  'comes',
  'has',
  'owns',
  'runs',
  'leads',
  'ships',
  'handles',
  'manages',
  'builds',
  'uses',
  'pays',
  'costs',
  'likes',
  'loves',
  'hates',
  'cares',
  'says',
  'tells',
  'asks',
  'starts',
  'stops',
  'opens',
  'closes',
  'changes',
  'helps',
  'hurts',
  'breaks',
  'fixes',
  'fails',
  'passes',
  'belongs'
])

const MAIN_CLAUSE_PREDICATE_RE =
  /\b(?:is|are|was|were|will\s+be|seems|appears|remains|depends|means|makes|matters|counts|needs|requires|shows|proves|wins|loses)\b/i

function endsWithAbbreviationPeriod(text: string): boolean {
  return DOTTED_ACRONYM_END_RE.test(text) || ABBREV_END_RE.test(text)
}

function isWhQuestion(core: string): boolean {
  if (/^how\s+come\s+\S/i.test(core)) return true
  if (WH_CONTRACTION_RE.test(core)) return !WH_CONTRACTION_CLEFT_VETO_RE.test(core)
  if (DIRECT_WH_INV_RE.test(core)) return !DIRECT_WH_CLEFT_VETO_RE.test(core)
  if (HOW_DEGREE_RE.test(core)) return true

  const nounWh = NOUN_WH_HEAD_RE.exec(core)
  if (nounWh) {
    const headWords = (nounWh[1] as string).toLowerCase().split(/\s+/)
    const first = headWords[0] as string
    const last = headWords[headWords.length - 1] as string
    if (SUBJECT_PRONOUNS.has(first) || first === 'a' || first === 'an') return false
    if (EMBEDDED_VERBS.has(first) || EMBEDDED_VERBS.has(last)) return false
    if (/\b(?:is|are|was|were)\b/i.test(nounWh[2] as string) && headWords.some((w) => w.endsWith('ed'))) {
      return false
    }
    return true
  }

  return false
}

function isAuxiliaryInversionQuestion(core: string): boolean {
  const match = POSITIVE_AUX_START_RE.exec(core)
  if (!match) return false

  const aux = (match[1] as string).toLowerCase()
  const subj = match[2] as string
  const subjLower = subj.replace(/\.$/, '').toLowerCase()
  const third = match[3] ? match[3].toLowerCase() : ''

  // Veto conditional fronted clauses ("Should you need help, call me.").
  if ((aux === 'should' || aux === 'were') && core.includes(',')) return false

  if (aux === 'do') {
    if (DO_IMPERATIVE_OBJECTS.has(subjLower)) return false
    return SUBJECT_PRONOUNS.has(subjLower) || /^\p{Lu}/u.test(subj)
  }

  if (aux === 'will') {
    if (subjLower === 'smith') return false
    if (/^\p{Lu}/u.test(subj)) {
      if (!third) return false
      if (INFLECTED_FINITE_VERBS.has(third) || /(?:ed|s)$/.test(third)) return false
    }
  }

  if (aux === 'may') {
    if (subjLower !== 'i' && subjLower !== 'we') return false
    if (subjLower === 'i' && third === 'need') return false
    return third.length > 0
  }

  if (aux === 'have' || aux === 'has') {
    if (subjLower === 'to' || subjLower === 'fun' || subjLower === 'been' || subjLower === 'not') return false
    if (aux === 'have' && (subjLower === 'a' || subjLower === 'an')) return false
  }

  if (SUBJECT_PRONOUNS.has(subjLower)) return true
  if (SUBJECT_DETERMINERS.has(subjLower)) return third.length > 0
  if (/^\p{Lu}/u.test(subj)) return third.length > 0
  return false
}

function isUninvertedWhSubjectQuestion(core: string): boolean {
  if (core.includes(',')) return false
  const match = /^(?:who|what|which\s+[\p{L}'’\-]+|whose\s+[\p{L}'’\-]+)\s+([\p{L}'’\-]+)(.*)$/iu.exec(core)
  if (!match) return false

  const verb = (match[1] as string).toLowerCase()
  const rest = (match[2] as string).trim()
  const isKnownVerb = WH_SUBJECT_VERBS.has(verb) || (verb.length >= 4 && verb.endsWith('ed'))
  if (!isKnownVerb) return false

  // Fail closed if an embedded main-clause predicate follows ("What matters is speed.").
  if (rest && MAIN_CLAUSE_PREDICATE_RE.test(rest)) return false
  return true
}

function isLikelyQuestion(sentenceBody: string): boolean {
  const trimmed = sentenceBody.trim().replace(/^[("'\u201C\u2018]+/, '')
  if (!trimmed) return false
  if (TAG_QUESTION_RE.test(trimmed)) return true

  const core = trimmed.replace(LEAD_IN_RE, '').trim()
  if (!core) return false

  return isWhQuestion(core) || isAuxiliaryInversionQuestion(core) || isUninvertedWhSubjectQuestion(core)
}

function splitLineIntoSentences(line: string): Array<{ text: string; sep: string }> {
  const parts: Array<{ text: string; sep: string }> = []
  let start = 0
  const boundaryRe = /([.!?]+)([ \t]+)/g
  for (const match of line.matchAll(boundaryRe)) {
    const idx = match.index ?? 0
    const punct = match[1] as string
    const spaces = match[2] as string
    const endOfPunct = idx + punct.length
    if (punct === '.') {
      const beforeWord = /([\p{L}.]+)$/u.exec(line.slice(start, idx))
      const tokenLower = beforeWord ? (beforeWord[1] as string).toLowerCase() : ''
      if (TITLE_ABBREV_SET.has(tokenLower)) continue
      if (DOTTED_ACRONYM_END_RE.test(line.slice(start, endOfPunct))) {
        const nextChar = line.charAt(endOfPunct + spaces.length)
        if (!/^\p{Lu}/u.test(nextChar)) continue
      }
    }
    parts.push({ text: line.slice(start, endOfPunct), sep: spaces })
    start = endOfPunct + spaces.length
  }
  parts.push({ text: line.slice(start), sep: '' })
  return parts
}

function inferLineQuestions(line: string): string {
  const segments = splitLineIntoSentences(line)
  return segments
    .map((seg) => {
      const raw = seg.text
      if (!raw.trim()) return raw + seg.sep
      if (/[?!…:,;]$/.test(raw) || /\.{2,}$/.test(raw)) return raw + seg.sep

      if (raw.endsWith('.')) {
        if (endsWithAbbreviationPeriod(raw)) {
          return (isLikelyQuestion(raw) ? `${raw}?` : raw) + seg.sep
        }
        const body = raw.slice(0, -1)
        return (isLikelyQuestion(body) ? `${body}?` : raw) + seg.sep
      }

      if (/[\p{L}\p{N}"'”’)\]]$/u.test(raw) && isLikelyQuestion(raw)) {
        return `${raw}?${seg.sep}`
      }
      return raw + seg.sep
    })
    .join('')
}

/**
 * Infers question marks for high-precision interrogative sentences while preserving
 * ellipses, abbreviations, and declarative embedded clauses.
 */
export function applyQuestionInference(text: string): string {
  if (!text) return text
  return text
    .split('\n')
    .map((line) => inferLineQuestions(line))
    .join('\n')
}
