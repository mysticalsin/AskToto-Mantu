/** When the coach asks the model at all, and which part of the call it sends. Most moments need no tip. */
import type { TranscriptLine } from '../transcript-line'
import { COACH_WINDOW_MAX_LINES } from './analysis'
import { speechLines } from './pace'

/** Never two checks closer than this. */
export const REASON_GAP_MS = 4_000
/** With no reason heard, a check still runs after this long, if enough was said since the last one. */
export const BACKSTOP_MS = 60_000
export const BACKSTOP_WORDS = 40
/** A reply this late answers a moment that has passed. */
export const STALE_REPLY_MS = 20_000

const WINDOW_MS = 90_000
const WINDOW_MAX_CHARS = 2_000
const LINE_MAX_CHARS = 600

export interface WindowLine {
  speaker: 'you' | 'them'
  text: string
  t: number
  name?: string
}

/** The last 90 seconds of final speech, newest kept within the character cap, with the names known. */
export function recentWindow(lines: readonly TranscriptLine[]): WindowLine[] {
  const speech = speechLines(lines)
  const newest = speech.length > 0 ? speech[speech.length - 1].t : 0
  const picked: WindowLine[] = []
  let chars = 0
  for (let i = speech.length - 1; i >= 0 && picked.length < COACH_WINDOW_MAX_LINES; i--) {
    const { speaker, t, name } = speech[i]
    if (t < newest - WINDOW_MS) break
    const text = speech[i].text.trim().slice(0, LINE_MAX_CHARS)
    chars += text.length
    if (chars > WINDOW_MAX_CHARS) break
    if (speaker === 'you' || speaker === 'them') {
      picked.push({ speaker, text, t, ...(name ? { name: name.slice(0, 60) } : {}) })
    }
  }
  return picked.reverse()
}

const QUESTION_START =
  /^(?:how|what|why|when|can you|do you|could you|would you|is there|what about|combien|comment|pourquoi|quand|est-ce)\b/i
/** Money, risk and worry, English and French. A false alarm costs one cheap call that may answer with silence. */
const SIGNAL =
  /(?<![\p{L}])(?:price|pricing|budget|costs?|expensive|discount|renewal|roi|sla|gdpr|soc2|compliance|security|competitors?|alternatives?|contracts?|timelines?|deadlines?|implementation|integration|migration|pilot|poc|legal|concerns?|concerned|worried|worry|worries|nervous|stretched|frozen|froze|risks?|stakeholders?|decision|board|funding|financement|block(?:ed|ing|er|s)?|delay(?:ed|s)?|only one|the only|no one|nobody|not sure|too much|tight|tarifs?|concurrents?|délais?|risques?|conformité|prix|cher|inqui[eè]t\p{L}*|peur|crain\p{L}*|soucis?|problèmes?|retard\p{L}*|serrée?s?|bloqu\p{L}*|décaler|dépasse|(?<!(?<![\p{L}])(?:une|la|cette|chaque|par|en|quelle|autre|même|bonne|nouvelle|vraie|ma|ta|sa|notre|votre|leur) )personne|seule?|n'arrive)(?![\p{L}])/iu

/** True when a newly arrived final `them` line asks something or raises money, a risk or a worry. */
export function hasUrgentSignal(lines: readonly TranscriptLine[], sinceIndex: number): boolean {
  return speechLines(lines)
    .slice(Math.max(0, sinceIndex))
    .some((line) => {
      const text = line.text.trim()
      return line.speaker === 'them' && (text.includes('?') || QUESTION_START.test(text) || SIGNAL.test(text))
    })
}

/** Words said in final lines from index `since` on. */
export function wordsSince(lines: readonly TranscriptLine[], since: number): number {
  return speechLines(lines)
    .slice(Math.max(0, since))
    .reduce((n, line) => n + line.text.split(/\s+/).filter(Boolean).length, 0)
}
