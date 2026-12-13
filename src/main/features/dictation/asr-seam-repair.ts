/**
 * C4: ASR Tokenization Seam Repairs. Pure.
 *
 * - `repairCollapsedRuns`: fixes spaced email domains (`mail@example. com`) and runs DP
 *   word-break on glued SentencePiece runs >= 10 chars (including glued email prefixes like
 *   `Iwanttousemyemail@example.com`), skipping URLs, paths, handles, camelCase, and CJK/Thai.
 * - `repairFragmentedWords`: merges common ASR subword splits (`trans cription`, `docu mentation`)
 *   and drops clipped-prefix false starts (`the t total`), preserving `a/i/o` and uppercase labels.
 * - `repairSeamCasing`: drops capitalized decode-window repeats (`how we How we`) and repairs
 *   stray mid-sentence capitals on common words while preserving `I`, `A`, and proper nouns.
 */

interface Span {
  readonly start: number
  readonly end: number
}
interface WordToken {
  readonly word: string
  readonly start: number
  readonly end: number
}
interface TextEdit {
  readonly start: number
  readonly end: number
  readonly replacement: string
}

const KNOWN_TLDS = new Set(
  'com org net edu gov io co ai fr de uk ca eu ch app dev me us info biz tv gg be nl es it pt jp'.split(' ')
)
const SECOND_LEVEL_CC = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac'])

const FUNCTION_WORDS = new Set(
  'a an the i me my mine we us our you your he him his she her it its they them their this that these those am is are was were be been being have has had do does did will would shall should can could may might must to of in for on with at by from up about into over after beneath under above out off down through during before between and or but if nor so yet as than because while when where who whom whose which what how why not no all any both each few more most other some such only own same too very just also there here then now'.split(
    ' '
  )
)

const LEXICON_WORDS = new Set([
  ...FUNCTION_WORDS,
  ...'want need use send get make take give go come see know think look find tell ask work seem feel try leave call keep let begin help show hear play run move live believe hold bring happen write provide sit stand lose pay meet include continue set learn change lead understand watch follow stop create speak read allow add spend grow open walk win offer remember love consider appear buy wait serve die expect build stay fall cut reach remain suggest raise pass sell require report decide pull check share review confirm update schedule deploy test fix push merge start close save copy paste edit delete list plan draft talk chat email mail message note notes text word words line lines file files folder link links page site web app code data team group client user person people friend manager director partner account project task item items issue bug feature release version deck slide slides doc docs report budget price pricing cost quote contract deal meeting phone number address name time day days week weeks month months year years hour hours minute minutes second today tomorrow yesterday morning afternoon evening night right left back home office room place world life hand part case point fact thing things way ways problem question answer idea goal step steps order end side head kind sort type form level rate value total full half high low big small large short long new old good great best better bad worse real sure clear ready fast slow hard easy free true false next last first third fourth fifth one two three four five six seven eight nine ten please thanks thank hello hi hey yes okay ok well still even much many little around away again never always often soon already almost enough maybe really actually probably definitely quickly directly'.split(
    ' '
  )
])

const PROTECTED_SINGLE_WORDS = new Set(
  'internationalization implementation communication documentation transcription configuration responsibility understanding unfortunately approximately automatically immediately information presentation organization architecture performance development environment engineering management opportunity requirement application experience everything production integration enterprise onboarding background conference deployment discussion evaluation experiment foundation generation government leadership middleware navigation newsletter operations percentage permission philosophy postgresql preference processing protection psychology publishing questioning recognition recommended refactoring reliability replacement reservation spreadsheet stakeholder subscription suggestions temperature terminology transaction translation transparent troubleshoot verification visualization authentication authorization notification specification collaboration demonstration recommendation infrastructure segmentation punctuation calendar schedule microphone keyboard somewhere something sometimes everywhere everyone everybody afternoon understand understood throughout altogether furthermore nevertheless notwithstanding'.split(
    ' '
  )
)

const MERGEABLE_ASR_WORDS = new Set([
  ...PROTECTED_SINGLE_WORDS,
  ...'transcriptions transcript transcripts translate translated document documents documented documenting dictation dictated dictating scheduled scheduling summary summarize meeting meetings automatic interaction interactions subscriptions kubernetes typescript javascript cloudflare electron accessibility pasteboard'.split(
    ' '
  )
])

const STANDALONE_COMMON_WORDS = new Set([
  ...LEXICON_WORDS,
  ...'formation action ment able ship ring band side board cast mark port post rest rule sale self sign site size spot star suit sync tech term tone tool tour town tree trip turn unit view vote warm warn wave west wide wild wind wing wire wise wish wood wrap yard zero zone pro sub pre auto micro inter trans under super multi semi anti meta para key sum cal'.split(
    ' '
  )
])

const NON_CLIPPED_PRECEDERS = new Set(
  'vitamin plan option type group phase stage part grade level class tier section item step point track series model version band block gate zone wing room ward unit line route team deck column row axis letter category appendix figure table'.split(
    ' '
  )
)

const PROTECTED_SPAN_PATTERNS: readonly RegExp[] = [
  /https?:\/\/[^\s<>)"']+/gi,
  /mailto:[^\s<>)"']+/gi,
  /(?:[a-zA-Z]:[\\/]|\\\\|\/[a-zA-Z0-9._-]+\/)[^\s<>)"']+/g,
  /(?<![A-Za-z0-9_])@[A-Za-z0-9._-]+/g
]

function findProtectedSpans(text: string): Span[] {
  const spans: Span[] = []
  for (const re of PROTECTED_SPAN_PATTERNS) {
    re.lastIndex = 0
    for (const match of text.matchAll(re)) {
      const start = match.index ?? 0
      spans.push({ start, end: start + match[0].length })
    }
  }
  return spans
}

function overlaps(start: number, end: number, spans: readonly Span[]): boolean {
  return spans.some((s) => start < s.end && end > s.start)
}

function buildKnownLookup(knownTerms?: readonly string[]): Map<string, string> {
  const map = new Map<string, string>()
  if (!knownTerms) return map
  for (const raw of knownTerms) {
    const trimmed = raw.trim()
    if (trimmed) map.set(trimmed.toLowerCase(), trimmed)
  }
  return map
}

function applyEdits(text: string, edits: readonly TextEdit[]): string {
  if (edits.length === 0) return text
  let out = ''
  let cursor = 0
  for (const edit of edits) {
    out += text.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  return out + text.slice(cursor)
}

function tokenizeAlpha(text: string): WordToken[] {
  const tokens: WordToken[] = []
  for (const match of text.matchAll(/\b[A-Za-z]+\b/g)) {
    const start = match.index ?? 0
    tokens.push({ word: match[0], start, end: start + match[0].length })
  }
  return tokens
}

function repairEmailSpacing(text: string): string {
  let out = text.replace(/([A-Za-z0-9._%+-]+)@[ \t]+([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, '$1@$2')
  const domainSpaceRe = /([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)\.[ \t]+([A-Za-z]{2,10})\b/g
  for (let pass = 0; pass < 2; pass += 1) {
    out = out.replace(domainSpaceRe, (full, prefix: string, tld: string) => {
      const lowerTld = tld.toLowerCase()
      if (!KNOWN_TLDS.has(lowerTld)) return full
      const labels = prefix.slice(prefix.indexOf('@') + 1).split('.')
      const lastLabel = (labels[labels.length - 1] ?? '').toLowerCase()
      if (labels.length >= 2 && KNOWN_TLDS.has(lastLabel) && !SECOND_LEVEL_CC.has(lastLabel)) return full
      if (labels.length >= 2 && /^[A-Z][a-z]+$/.test(tld)) return full
      return `${prefix}.${lowerTld}`
    })
  }
  return out
}

function dpWordBreak(lower: string, allowUnlistedTail: boolean): string[] | null {
  const n = lower.length
  const dp = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY)
  const prev = new Array<number>(n + 1).fill(-1)
  dp[0] = 0

  for (let i = 1; i <= n; i += 1) {
    const minJ = Math.max(0, i - 14)
    for (let j = minJ; j < i; j += 1) {
      if (!Number.isFinite(dp[j] as number)) continue
      const word = lower.slice(j, i)
      const isListed = LEXICON_WORDS.has(word)
      const isTailWildcard = allowUnlistedTail && i === n && word.length >= 3 && word.length <= 10 && j > 0
      if (!isListed && !isTailWildcard) continue

      const stepCost = isListed
        ? word.length === 1
          ? 2.8
          : FUNCTION_WORDS.has(word)
            ? 1.0
            : 1.35 + (word.length <= 2 ? 0.9 : 0)
        : 4.5 + word.length * 0.85
      const candidate = (dp[j] as number) + stepCost
      if (candidate < (dp[i] as number)) {
        dp[i] = candidate
        prev[i] = j
      }
    }
  }

  if (!Number.isFinite(dp[n] as number)) return null
  const words: string[] = []
  for (let idx = n; idx > 0; ) {
    const start = prev[idx] as number
    if (start < 0) return null
    words.push(lower.slice(start, idx))
    idx = start
  }
  return words.reverse()
}

function splitCollapsedRun(
  run: string,
  knownMap: ReadonlyMap<string, string>,
  allowUnlistedTail: boolean
): string[] | null {
  if (run.length < 10 || !/^[A-Za-z]+$/.test(run)) return null
  if (/[a-z][A-Z]/.test(run) || /[A-Z]{2}/.test(run)) return null
  const lower = run.toLowerCase()
  if (knownMap.has(lower) || PROTECTED_SINGLE_WORDS.has(lower) || LEXICON_WORDS.has(lower)) return null

  const words = dpWordBreak(lower, false) ?? (allowUnlistedTail ? dpWordBreak(lower, true) : null)
  if (!words || words.length < 3) return null

  let functionWordCount = 0
  for (const w of words) {
    if (FUNCTION_WORDS.has(w)) functionWordCount += 1
  }
  if (functionWordCount === 0) return null
  if (words.length === 3 && functionWordCount < 2 && run.length < 12) return null

  if (/^[A-Z]/.test(run)) {
    const first = words[0] as string
    words[0] = first.charAt(0).toUpperCase() + first.slice(1)
  }
  return words
}

/** Repairs spaced email domains and splits glued lowercase/SentencePiece prose runs >= 10 chars. */
export function repairCollapsedRuns(text: string, knownTerms?: readonly string[]): string {
  if (!text) return text
  const knownMap = buildKnownLookup(knownTerms)
  let out = repairEmailSpacing(text)

  out = out.replace(
    /(?<![A-Za-z0-9._%+-])([A-Za-z]{10,})(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g,
    (full, localPart: string, domain: string) => {
      const words = splitCollapsedRun(localPart, knownMap, true)
      if (!words || words.length < 3) return full
      return `${words.slice(0, -1).join(' ')} ${words[words.length - 1] as string}${domain}`
    }
  )

  const protectedSpans = findProtectedSpans(out)
  for (const m of out.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g)) {
    const start = m.index ?? 0
    protectedSpans.push({ start, end: start + m[0].length })
  }

  const edits: TextEdit[] = []
  for (const match of out.matchAll(/(?<![A-Za-z0-9_/@.-])[A-Za-z]{10,}(?![A-Za-z0-9_@.-])/g)) {
    const start = match.index ?? 0
    const run = match[0]
    if (overlaps(start, start + run.length, protectedSpans)) continue
    const words = splitCollapsedRun(run, knownMap, false)
    if (words) edits.push({ start, end: start + run.length, replacement: words.join(' ') })
  }
  return applyEdits(out, edits)
}

function matchInitialCase(source: string, target: string): string {
  return /^[A-Z]/.test(source) && /^[a-z]/.test(target) ? target.charAt(0).toUpperCase() + target.slice(1) : target
}

/**
 * Merges common ASR subword splits (`trans cription` -> `transcription`) and removes
 * clipped-prefix false starts (`the t total` -> `the total`), preserving `a/i/o` and uppercase labels.
 */
export function repairFragmentedWords(text: string, knownTerms?: readonly string[]): string {
  if (!text) return text
  const knownMap = buildKnownLookup(knownTerms)
  const tokens = tokenizeAlpha(text)
  const mergeEdits: TextEdit[] = []

  for (let i = 0; i < tokens.length - 1; i += 1) {
    const left = tokens[i] as WordToken
    const right = tokens[i + 1] as WordToken
    if (text.slice(left.end, right.start) !== ' ') continue
    if (left.word.length < 2 || left.word.length > 12 || !/^[a-z]{2,14}$/.test(right.word)) continue

    const leftLower = left.word.toLowerCase()
    const rightLower = right.word.toLowerCase()
    const combined = leftLower + rightLower
    const knownCanonical = knownMap.get(combined)
    if (!knownCanonical && !MERGEABLE_ASR_WORDS.has(combined)) continue
    if (STANDALONE_COMMON_WORDS.has(leftLower) && STANDALONE_COMMON_WORDS.has(rightLower)) continue

    mergeEdits.push({
      start: left.start,
      end: right.end,
      replacement: matchInitialCase(left.word, knownCanonical ?? combined)
    })
    i += 1
  }

  return applyEdits(text, mergeEdits).replace(
    /(^|[\s([{"'])([b-hj-np-z])[ \t]+([a-z]{3,})\b/g,
    (full, lead: string, single: string, nextWord: string, offset: number, fullStr: string) => {
      if (single !== nextWord.charAt(0)) return full
      const prevMatch = /([A-Za-z]+)$/.exec(fullStr.slice(0, offset).trimEnd())
      if (prevMatch && NON_CLIPPED_PRECEDERS.has((prevMatch[1] as string).toLowerCase())) return full
      return `${lead}${nextWord}`
    }
  )
}

function isSentenceInitialAt(text: string, offset: number): boolean {
  return (
    offset === 0 ||
    /(?:^|[.!?][ \t]+|\n(?:[-*][ \t]+|\d+\.[ \t]+)?|:[ \t]+)[("'\u201C\u2018]*$/.test(text.slice(0, offset))
  )
}

function matchesCapitalizedRepeat(text: string, tokens: readonly WordToken[], startIdx: number, len: number): boolean {
  const firstHead = tokens[startIdx] as WordToken
  const secondHead = tokens[startIdx + len] as WordToken
  if (!/^[A-Z]/.test(secondHead.word)) return false
  if (len === 1 && !/^[a-z]{2,}$/.test(firstHead.word)) return false

  for (let j = 0; j < len; j += 1) {
    const a = tokens[startIdx + j] as WordToken
    const b = tokens[startIdx + len + j] as WordToken
    if (a.word.toLowerCase() !== b.word.toLowerCase()) return false
    if (!/^[ \t]+$/.test(text.slice(a.end, (tokens[startIdx + j + 1] as WordToken).start))) return false
    if (j < len - 1 && !/^[ \t]+$/.test(text.slice(b.end, (tokens[startIdx + len + j + 1] as WordToken).start))) {
      return false
    }
  }
  return true
}

/**
 * Drops capitalized decode-window repeats (`how we How we` -> `how we`) and repairs stray
 * mid-sentence capitals on common words while preserving `I`, `A`, and consecutive proper nouns.
 */
export function repairSeamCasing(text: string): string {
  if (!text) return text

  const initialTokens = tokenizeAlpha(text)
  const repeatEdits: TextEdit[] = []
  for (let i = 0; i < initialTokens.length; i += 1) {
    let matchedLen = 0
    for (let k = Math.min(4, Math.floor((initialTokens.length - i) / 2)); k >= 1; k -= 1) {
      if (matchesCapitalizedRepeat(text, initialTokens, i, k)) {
        matchedLen = k
        break
      }
    }
    if (matchedLen > 0) {
      repeatEdits.push({
        start: (initialTokens[i + matchedLen - 1] as WordToken).end,
        end: (initialTokens[i + 2 * matchedLen - 1] as WordToken).end,
        replacement: ''
      })
      i += 2 * matchedLen - 1
    }
  }

  const out = applyEdits(text, repeatEdits)
  const protectedSpans = findProtectedSpans(out)
  const wordTokens = tokenizeAlpha(out)
  const casingEdits: TextEdit[] = []

  for (let i = 0; i < wordTokens.length; i += 1) {
    const tok = wordTokens[i] as WordToken
    if (tok.word.length < 2 || !/^[A-Z][a-z]+$/.test(tok.word)) continue
    if (overlaps(tok.start, tok.end, protectedSpans) || isSentenceInitialAt(out, tok.start)) continue
    const lower = tok.word.toLowerCase()
    if (!FUNCTION_WORDS.has(lower)) continue

    const prev = wordTokens[i - 1]
    const next = wordTokens[i + 1]
    const prevIsAdjCap =
      prev !== undefined &&
      /^[ \t]+$/.test(out.slice(prev.end, tok.start)) &&
      /^[A-Z]/.test(prev.word) &&
      !isSentenceInitialAt(out, prev.start)
    const nextIsAdjCap =
      next !== undefined && /^[ \t]+$/.test(out.slice(tok.end, next.start)) && /^[A-Z]/.test(next.word)
    if (prevIsAdjCap || nextIsAdjCap) continue

    casingEdits.push({ start: tok.start, end: tok.end, replacement: lower })
  }

  return applyEdits(out, casingEdits)
}
