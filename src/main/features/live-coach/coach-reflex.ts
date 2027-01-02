/**
 * coach-reflex.ts: commitments read from the lines without a model (EN + FR).
 *
 * It never writes a line to say: a pattern match cannot tell "too expensive" from "the price is fine", so an
 * objection is the model's to answer, or nobody's.
 */
import type { CoachAnalyzeRequest, CoachModelOutput } from '@shared/live-coach/analysis'
import { isDoneOnTheSpot, splitSentences } from '@shared/live-coach/commitments'

type ReflexCapture = CoachModelOutput['captures'][number]

const COMMITMENT_RE =
  /\b(i(?:'ll| will) send|i(?:'ll| will) share|i(?:'ll| will) follow up|we(?:'ll| will) send|we(?:'ll| will) deliver|we(?:'ll| will) prepare|by (?:monday|tuesday|wednesday|thursday|friday|tomorrow|next week|end of week)|je vous envoie|je vais envoyer|on vous envoie|on partage|d['’]ici (?:lundi|mardi|mercredi|jeudi|vendredi|demain|la semaine prochaine))\b/i

/** At least 4 words in a row as said, at most 18 words and 140 characters. An over-long word (a link) is stepped over. */
function extractEvidenceQuote(text: string): string | null {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  for (let start = 0; start <= words.length - 4; start++) {
    let quote = words[start] ?? ''
    if (quote.length > 140) continue
    let count = 1
    for (const word of words.slice(start + 1)) {
      const next = `${quote} ${word}`
      if (next.length > 140 || count === 18) break
      quote = next
      count += 1
    }
    if (count >= 4) return quote
  }
  return null
}

function compactCaptureText(text: string): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  return words.slice(0, 10).join(' ').slice(0, 96)
}

/** Explicit commitments from either speaker in the latest lines, newest first, at most two. */
export function buildInstantCoachReflex(request: Pick<CoachAnalyzeRequest, 'lines'>): CoachModelOutput {
  const recent = request.lines.slice(-6)
  const captures: ReflexCapture[] = []
  for (let i = recent.length - 1; i >= 0 && captures.length < 2; i--) {
    const line = recent[i]
    if (!line) continue
    // The same rule as the local capture, sentence by sentence: what is done on the spot is not a promise, and a
    // promise made on the same line still is.
    const said = splitSentences(line.text).find((s) => COMMITMENT_RE.test(s) && !isDoneOnTheSpot(s))
    const quote = said ? extractEvidenceQuote(said) : null
    if (!said || !quote) continue
    captures.push({ kind: 'commitment', text: compactCaptureText(said), quote, by: line.speaker })
  }
  return { checklist: [], captures, insights: [] }
}

/** Adds the commitments the model missed. A reply that could not be read stays unread: the check failed. */
export function mergeCoachReflex(llm: CoachModelOutput | null, reflex: CoachModelOutput): CoachModelOutput | null {
  if (!llm) return null
  const held = new Set(llm.captures.map((c) => c.quote.toLowerCase()))
  const captures = [...llm.captures, ...reflex.captures.filter((c) => !held.has(c.quote.toLowerCase()))].slice(0, 8)
  return { checklist: llm.checklist, captures, insights: llm.insights ?? [] }
}
