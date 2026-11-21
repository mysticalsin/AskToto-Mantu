/**
 * In-conversation address clues for Tony's two-clue speaker rule.
 * A greeting such as "Hi Tony" is one clue. It is independent of a Teams display name only when a
 * different speaker says it. Generic greetings and a one-letter token are not names.
 *
 * Adjacent-turn window: N = 2 transcript lines, T = 20 seconds. The addressed person must be the
 * next speaker to talk after the greeting. A later word of a display name, on its own, is not agreement.
 */

const SECOND_TOKEN_SKIP = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'can',
  'could',
  'for',
  'from',
  'i',
  'in',
  'is',
  "it's",
  'its',
  'just',
  'let',
  "let's",
  'lets',
  'meet',
  'my',
  'now',
  'of',
  'ok',
  'okay',
  'on',
  'our',
  'please',
  'so',
  'thank',
  'thanks',
  'that',
  'the',
  'this',
  'to',
  'today',
  'uh',
  'um',
  'was',
  'we',
  'welcome',
  'well',
  'were',
  'will',
  'with',
  'would',
  'your'
])

const NOT_A_NAME = new Set([
  'all',
  'anybody',
  'anyone',
  'audience',
  'boss',
  'buddy',
  'buddies',
  'call',
  'channel',
  'chat',
  'children',
  'class',
  'client',
  'clients',
  'coach',
  'colleague',
  'colleagues',
  'company',
  'crew',
  'customer',
  'customers',
  'darling',
  'dear',
  'doctor',
  'dr',
  'dude',
  'dudes',
  'everybody',
  'everyone',
  'folks',
  'friend',
  'friends',
  'gang',
  'gentleman',
  'gentlemen',
  'group',
  'groups',
  'guys',
  'honey',
  'kid',
  'kids',
  'ladies',
  'lady',
  "ma'am",
  'maam',
  'madam',
  'mate',
  'mates',
  'meeting',
  'miss',
  'mister',
  'mr',
  'mrs',
  'ms',
  'neighbor',
  'neighbour',
  'pal',
  'pals',
  'partner',
  'partners',
  'peeps',
  'people',
  'person',
  'prof',
  'professor',
  'room',
  'sir',
  'somebody',
  'someone',
  'squad',
  'stranger',
  'strangers',
  'team',
  'there',
  'user',
  'users',
  'world',
  "y'all",
  'yall',
  'you'
])

/** At most this many transcript lines may sit between a greeting and the reply. */
export const ADDRESS_TURN_WINDOW = 2

/** The reply must start within this many milliseconds of the greeting. */
export const ADDRESS_TIME_WINDOW_MS = 20_000

export type NameAgreement = 'full' | 'given' | 'given-and-family' | 'ambiguous' | 'none'

export interface SpokenAddress {
  speakerKey: string
  turnsAway: number
  elapsedMs: number
  tokens: string[]
  nextSpeakerKey: string
}

/** A token can be part of a spoken name. Generic greetings and one-letter tokens cannot. */
export function isSpokenNameToken(token: string): boolean {
  const normalized = token.trim().toLowerCase()
  return normalized.length >= 2 && !NOT_A_NAME.has(normalized)
}

/** Cluster label, the local mic, or the capture channel when the person is not otherwise known. */
export function transcriptSpeakerKey(line: { speaker: string; name?: string }): string {
  const label = line.name?.trim() ?? ''
  if (/^speaker \d+$/i.test(label)) return `cluster:${label.toLowerCase()}`
  if (line.speaker === 'you') return 'mic'
  return `channel:${line.speaker}`
}

function addressPattern(): RegExp {
  return /(?:^|[\s.!?])(?:hi|hey|hello)\b[,!]?\s+([\p{L}][\p{L}'-]*)(?:\s+([\p{L}][\p{L}'-]*))?/giu
}

/** Name phrases addressed in one utterance. Each phrase is the given name, or the given name plus the next name word. */
export function addressedPhrases(text: string): string[][] {
  const found: string[][] = []
  for (const match of text.matchAll(addressPattern())) {
    const first = match[1]?.trim().toLowerCase() ?? ''
    if (!isSpokenNameToken(first)) continue
    const second = match[2]?.trim().toLowerCase() ?? ''
    if (second && isSpokenNameToken(second) && !SECOND_TOKEN_SKIP.has(second)) found.push([first, second])
    else found.push([first])
  }
  return found
}

/** Lowercased name tokens addressed in one utterance. Not a confirmation by themselves. */
export function addressedNameTokens(text: string): string[] {
  const found: string[] = []
  for (const phrase of addressedPhrases(text)) {
    for (const token of phrase) found.push(token)
  }
  return found
}

/** Every addressed token in the local transcript, lowercased. Teams cue text is not scanned. */
export function addressedNamesInLines(lines: readonly { text: string }[]): Set<string> {
  const found = new Set<string>()
  for (const line of lines) {
    for (const token of addressedNameTokens(line.text)) found.add(token)
  }
  return found
}

/**
 * How an address compares with a display name.
 * `given` is the full first word. `given-and-family` is the first and last word.
 * `full` is the display name in order. A single later word is `ambiguous` and must not confirm.
 */
export function nameAgreement(displayName: string, tokens: readonly string[]): NameAgreement {
  const parts = displayName.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const addressed = tokens.map((token) => token.trim().toLowerCase()).filter(Boolean)
  if (parts.length === 0 || addressed.length === 0) return 'none'
  const given = parts[0]
  const family = parts[parts.length - 1]
  if (addressed.length === parts.length && addressed.every((token, index) => token === parts[index])) return 'full'
  if (addressed.length === 2 && parts.length >= 2 && addressed[0] === given && addressed[1] === family) {
    return 'given-and-family'
  }
  if (addressed.length === 1) {
    if (parts.length === 1 && addressed[0] === given) return 'full'
    if (addressed[0] === given) return 'given'
    if (parts.slice(1).includes(addressed[0])) return 'ambiguous'
  }
  return 'none'
}

/** A single addressed token agrees only as the full given name or the whole display name. */
export function teamsNameAgreesWithAddress(teamsName: string, addressed: ReadonlySet<string>): boolean {
  for (const token of addressed) {
    const agreement = nameAgreement(teamsName, [token])
    if (agreement === 'full' || agreement === 'given' || agreement === 'given-and-family') return true
  }
  return false
}

/** Greetings within the adjacent-turn window before `index`, still unchecked against the display name. */
export function addressCandidates(
  lines: readonly { speaker: string; name?: string; text: string; t: number }[],
  index: number
): SpokenAddress[] {
  const here = lines[index]
  if (!here) return []
  const found: SpokenAddress[] = []
  for (let back = 1; back <= ADDRESS_TURN_WINDOW && index - back >= 0; back++) {
    const prior = lines[index - back]
    const priorKey = transcriptSpeakerKey(prior)
    let nextSpeakerKey = transcriptSpeakerKey(here)
    for (let k = index - back + 1; k <= index; k++) {
      const key = transcriptSpeakerKey(lines[k])
      if (key !== priorKey) {
        nextSpeakerKey = key
        break
      }
    }
    for (const tokens of addressedPhrases(prior.text)) {
      found.push({
        speakerKey: priorKey,
        turnsAway: back,
        elapsedMs: here.t - prior.t,
        tokens,
        nextSpeakerKey
      })
    }
  }
  return found
}
