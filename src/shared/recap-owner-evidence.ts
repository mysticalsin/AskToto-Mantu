/**
 * Words alone cannot tie a French line to an English task. So the step that writes the summary cites, after each
 * task with an owner, the words of the line that shows it (`| Said: "..."`, never shown), and that line is checked
 * here: it was really said, and either the owner said it about themselves or it hands the work to them by name.
 */
import type { TranscriptLine } from './transcript-line'
import { commitments, folded, realName } from './task-speakers'

const FIELD = /[ \t]*\|[ \t]*\**(?:Said|Dit)\**[ \t]*:\**[ \t]*/.source
const END = /(?=[ \t]*\|[ \t]*\**(?:owner|responsable|due|echeance|échéance)\b|[\r\n]|$)/.source
const QUOTED = new RegExp(`${FIELD}(?=["“«]|$).*?${END}`, 'gim')
const ANY = new RegExp(`${FIELD}(.*?)${END}`, 'gi')

const BRACKETED = /[ \t]*\((?:Said|Dit)[ \t]*:[ \t]*["“«][^\r\n]*?["”»][ \t]*\)/gi

/** For text on its way to the screen or the clipboard. Also takes off a citation that is still streaming in. */
export const stripCitations = (text: string): string => text.replace(BRACKETED, '').replace(QUOTED, '')

/** A row without its citations, and the first cited words. */
export function splitCitation(row: string): { row: string; said: string } {
  let said = ''
  const rest = row.replace(BRACKETED, '').replace(ANY, (_, cited: string) => {
    said ||= cited
    return ''
  })
  return { row: rest, said }
}

/** A citation a model put on a line of its own, under the task. */
export const CITATION_ROW = /^\s*(?:[-*] )?\**(?:Said|Dit)\**\s*:\**\s*["“«]/i

const plain = (text: string): string => folded(text).replace(/[’‘]/g, "'")
const flat = (text: string): string =>
  ` ${plain(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `
const sentences = (text: string): string[] => text.split(/(?<=[.!?…])\s+/)

/** Kinds of action, English and French, so that "send" and "je vais relire" are known to differ. */
const ACTIONS = [
  /\b(?:send|sent|share|forward|provide|deliver|submit|e-?mail|envoy|envoi|enverr|partag|transmet|transmettr|fourni)/,
  /\b(?:review|check|verify|validat|proofread|audit|relir|relis|revoi|reverr|revis|verifi|valid|regard)/,
  /\b(?:sign|signature|approv|approuv)/,
  /\b(?:prepar|draft|(?:re)?writ|build|redig|reecri|ecri|construi)/,
  /\b(?:update|mett?(?:re|s)? a jour|mise a jour|actualis)/,
  /\btest/,
  /\b(?:open|ouvr)/,
  /\b(?:warn|inform|notify|prevenir|previens|avertir|invit)/,
  /\b(?:schedul|book|organi[sz]|arrang|planifi|reserv|cale)/,
  /\b(?:call|contact|reply|respond|answer|follow[ -]up|get back|come back|appel|rappel|repond|recontact|revien)/
]
const actions = (text: string): number[] => {
  const said = plain(text)
  return ACTIONS.flatMap((kind, i) => (kind.test(said) ? [i] : []))
}
/** Unknown on either side says nothing. */
const otherAction = (a: number[], b: number[]): boolean => !!a.length && !!b.length && !a.some((i) => b.includes(i))

// "m'en " is read as "m'" and "en ". Listed as well, it doubles the work with every repeat.
const I_WILL =
  /\b(?:i'll|i will|i can|i am going to|i'm going to|i'm on it|let me|i've got (?:it|this|that)|leave (?:it|that|this) (?:with|to) me|i(?:'ll)? take|je (?:(?:vous|te|lui|leur|le|la|les|en|y) |t'|l'|m')*(?:[a-z]+(?:erai|irai|drai|rrai)|vais|occupe|charge|prends|fais|peux|envoie|prepare|note|gere|regarde|reviens|confirme|relis|verifie|rappelle)|j'(?:envoie|enverrai|ajoute|appelle|organise|y vais)|c'est moi qui)\b/
const REFUSED =
  /\b(?:won't|can't|cannot|not able|i (?:will|can|am|do) not|i don't|je ne|je n'|je (?:[a-z']+ ){0,3}pas|j'ai pas)\b/
const UNSURE = /\b(?:if|whether|si|not sure|doubt|pense pas|pas sur)\b/

/** "I'll ask Paul to send it" takes nothing on. */
const HANDS_ON = /\b(?:i'll|i will|i can|let me|je vais|je peux) (?:just )?(?:ask|tell|remind|demander a)\b/

const takes = (sentence: string): boolean => {
  const said = plain(sentence)
  if (said.endsWith('?') || REFUSED.test(said) || HANDS_ON.test(said)) return false
  const promise = I_WILL.exec(said)
  return commitments(sentence).length > 0 || (!!promise && !UNSURE.test(said.slice(0, promise.index)))
}

/** A bare yes: it takes on what the line before asked. */
const YES =
  /^ (?:(?:yes|yeah|oui) )?(?:ok|okay|sure|yes|oui|d accord|will do|no problem|pas de souci|pas de probleme|bien sur|ca marche)(?: [a-z]+){0,3} $/

/** The work is asked of this person, or said to be theirs, with their name. A greeting or a mention is neither. */
function handedTo(sentence: string, who: string): boolean {
  const said = plain(sentence)
  if (/\b(?:not|won't|can't|never|pas|jamais|if|si)\b/.test(said)) return false
  const n = `(?<![a-z-])${who}(?![a-z-])`
  const ask = '(?:can|could|would|will) you'
  const demande = '(?:peux-tu|tu peux|tu pourrais|pourrais-tu|pouvez-vous|vous pouvez|pourriez-vous)'
  return new RegExp(
    [
      `${n}(?: [a-z-]+)?,? ${ask}\\b`,
      `\\b(?:${ask}|${demande})\\b[^.?!]*, ${n} ?[?.!]?$`,
      `${n}, (?:please\\b|peux|tu |vous |pourrai|pouvez|pourriez|est-ce que|merci de\\b|i need you|je te laisse|je vous laisse)`,
      `${n} (?:will|is going to|is gonna|needs to|has to|takes|is taking|can take|va|s'occupe|se charge|prend|enverra|doit)\\b`,
      `\\b(?:ask|asking|demander a|demande a) ${n} (?:to|de|d')`,
      `\\b(?:over to you|it's yours|c'est pour toi|a toi), ${n}`
    ].join('|')
  ).test(said)
}

/** Capitalised words that may be a person's name, leaving out those that only start a sentence. */
const NAMES =
  /(?<![\p{L}-])(?!(?:The|This|That|She|They|You|Who|Someone|Nobody|And|But|Actually|Elle|Ils|Vous|Qui|Donc|Alors)(?![\p{L}-]))\p{Lu}\p{Ll}{2,}(?![\p{L}-])/gu

const SELF = new Set(['you', 'me', 'moi', 'vous'])

/**
 * Whether a name is the user's own. First person means the speaker of that line and nobody else, so a name is
 * theirs only when they introduce themselves with it, or the other side calls them by it and they never say it.
 */
export function isUser(who: string, lines: readonly TranscriptLine[], others: ReadonlySet<string>): boolean {
  if (SELF.has(who)) return true
  if ([...others].some((name) => flat(name).startsWith(` ${who} `))) return false
  const said = lines.filter((line) => line.speaker === 'you').map((line) => flat(line.text))
  const introduced = new RegExp(` (?:i m|i am|this is|je suis|moi c est|je m appelle) ${who} `)
  if (said.some((text) => introduced.test(text))) return true
  const called = new RegExp(
    `\\b(?:hi|hello|hey|thanks|thank you|bonjour|salut|merci),? ${who}(?![a-z'-])|` +
      `(?<![a-z-])${who}, (?:can you|could you|would you|will you|peux|tu |vous |pouvez|pourriez|pourrais)`
  )
  return (
    lines.some((line) => line.speaker !== 'you' && called.test(plain(line.text))) &&
    !said.some((text) => text.includes(` ${who} `))
  )
}

/** The lines that hold the cited words; none when the citation is too short to point at one. */
export function citedAt(said: string, lines: readonly TranscriptLine[]): { quote: string; at: number[] } {
  // A model may copy the label with the line, or cut the middle of a long one: the longest piece is looked for.
  const piece = said
    .replace(/^[\s"“«]*(?:(?:THEM|YOU|SPEAKER)\b[^:]{0,60}:)?|["”»\s]*$/g, '')
    .split(/\.\.\.|…/)
    .sort((a, b) => b.length - a.length)[0]
  const quote = flat(piece)
  if (quote.trim().split(' ').length < 3 && !YES.test(quote)) return { quote, at: [] }
  return { quote, at: lines.flatMap((line, i) => (flat(line.text).includes(quote) ? [i] : [])) }
}

export function citedLineShows(
  said: string,
  who: string,
  task: string,
  lines: readonly TranscriptLine[],
  others: ReadonlySet<string>
): boolean {
  const { quote, at } = citedAt(said, lines)
  if (!who) return false
  const wanted = actions(task)
  const named = (line: TranscriptLine): string => flat(realName(line)).trim().split(' ')[0]
  const shows = (i: number): boolean => {
    const line = lines[i]
    const cited = sentences(line.text).filter((s) => quote.includes(flat(s)) || flat(s).includes(quote))
    const theirs = realName(line) ? named(line) === who : line.speaker === 'you' && isUser(who, lines, others)
    const fits = (s: string): boolean => !otherAction(wanted, actions(s))
    const asked = theirs && i > 0 && YES.test(flat(line.text))
    const shown =
      cited.some((s) => fits(s) && (handedTo(s, who) || (theirs && !YES.test(flat(line.text)) && takes(s)))) ||
      (asked && sentences(lines[i - 1].text).some((s) => fits(s) && handedTo(s, who)))
    if (!shown) return false
    const later = lines.slice(i + 1)
    // Turned down by the next voice, or given to somebody else afterwards.
    if (later.slice(0, 2).some((l) => (named(l) === who || !theirs) && REFUSED.test(plain(l.text)))) return false
    return !later.some((l) =>
      sentences(l.text).some(
        (s) =>
          actions(s).some((kind) => wanted.includes(kind)) &&
          (s.match(NAMES) ?? []).map(folded).some((name) => name !== who && handedTo(s, name))
      )
    )
  }
  return at.length > 0 && at.every(shows)
}
