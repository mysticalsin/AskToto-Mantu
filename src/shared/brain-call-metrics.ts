/**
 * Deterministic call metrics (enterprise plan S3b): computed from the saved transcript text, no model involved.
 * The transcript carries one line per utterance, `**[HH:MM:SS] You:** ...`, `Them (Name)` or `Speaker`; the side
 * label is the only speaker identity used. `You` is the signed-in user (the mic side); a `Speaker` line is not
 * attributed to either side and is excluded from the talk ratio.
 *
 * Honest limits: line timestamps are whole seconds, so interruptions are a conservative proxy (a turn change within
 * 2 s that cut the previous line off mid-sentence) and are null when the transcript has no timestamps; question
 * openness is judged from the first words (EN/FR/PT) and counts only clear open questions.
 */
import type { CallMetrics, OpportunityBlock } from './brain-opportunity'

type Side = 'you' | 'them' | 'unknown'
interface Turn {
  side: Side
  text: string
  /** Seconds since the first stamped line, rolled over midnight; null when the line has no clock. */
  t: number | null
  words: number
}

const LINE = /^\*\*\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s+([^:*\n][^:\n]{0,60}?)(?:\s*\([^)]*\))?:\*\*\s*(.*)$/

const countWords = (s: string): number => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length

/** Parse the saved transcript into turns; lines that are not utterances (headings, language markers) are skipped. */
export function parseTurns(text: string): Turn[] {
  const turns: Turn[] = []
  let day = 0
  let prevClock = -1
  for (const raw of text.split('\n')) {
    const m = LINE.exec(raw.trim())
    if (!m) continue
    const clock =
      m[3] !== undefined
        ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
        : Number(m[1]) * 60 + Number(m[2])
    if (prevClock >= 0 && clock + 3600 < prevClock) day += 86400
    prevClock = clock
    const speaker = m[4].trim()
    const side: Side =
      speaker === 'You'
        ? 'you'
        : /^Speaker(?:\s+\d+)?$/i.test(speaker)
          ? 'unknown'
          : 'them'
    const body = m[5].trim()
    turns.push({ side, text: body, t: clock + day, words: countWords(body) })
  }
  return turns
}

const FILLER = /^(?:so|and|ok|okay|right|well|now|then|alors|et|bon|ben|donc|e|entao|então|mas|but)[\s,]+/i
const OPEN_START =
  /^(?:what|how|why|where|who|whom|whose|which|when|tell me|walk me|help me understand|describe|talk me|explain|what's|how's|que|quoi|quel(?:le)?s?|quand|comment|pourquoi|où|ou|qui|parlez-moi|racontez|expliquez|décrivez|como|por que|porque|qual|quais|o que|quando|onde|quem|me conte|me fale|explique)\b/i

/** Questions in the user's turns: sentence-level, ending in '?'. */
export function countQuestions(userTexts: readonly string[]): { total: number; open: number } {
  let total = 0
  let open = 0
  for (const t of userTexts) {
    for (const sentence of t.match(/[^.!?…]+[.!?…]*/g) ?? []) {
      const s = sentence.trim()
      if (!s.endsWith('?')) continue
      total++
      let head = s.toLowerCase()
      for (let i = 0; i < 2 && FILLER.test(head); i++) head = head.replace(FILLER, '')
      if (OPEN_START.test(head)) open++
    }
  }
  return { total, open }
}

const ENDS_SENTENCE = /[.!?…"')\]]$/

function longestMonologue(turns: readonly Turn[]): { words: number; seconds: number | null } {
  let best = { words: 0, seconds: null as number | null }
  for (let i = 0; i < turns.length; ) {
    if (turns[i].side !== 'you') {
      i++
      continue
    }
    let j = i
    let words = 0
    while (j < turns.length && turns[j].side === 'you') words += turns[j++].words
    const start = turns[i].t
    const end = j < turns.length ? turns[j].t : turns[j - 1].t
    const seconds = start !== null && end !== null ? Math.max(0, end - start) : null
    if (words > best.words) best = { words, seconds }
    i = j
  }
  return best
}

function interruptions(turns: readonly Turn[]): { byYou: number; ofYou: number } | null {
  if (!turns.some((t) => t.t !== null)) return null
  let byYou = 0
  let ofYou = 0
  for (let i = 1; i < turns.length; i++) {
    const prev = turns[i - 1]
    const cur = turns[i]
    if (prev.side === 'unknown' || cur.side === 'unknown' || prev.side === cur.side) continue
    if (prev.t === null || cur.t === null || cur.t - prev.t > 2) continue
    if (prev.words < 3 || ENDS_SENTENCE.test(prev.text)) continue
    if (cur.side === 'you') byYou++
    else ofYou++
  }
  return { byYou, ofYou }
}

type NextStepInput = Pick<OpportunityBlock, 'next_steps'> & { run: { status: string } }

/** Whether a next step was agreed, from the second pass when it produced steps, else from spoken commitments. */
export function nextStepFrom(
  opportunity: NextStepInput | undefined,
  commitments: ReadonlyArray<{ due_hint?: string }>
): Pick<CallMetrics, 'next_step_agreed' | 'next_step_dated' | 'next_step_source'> {
  const ran = !!opportunity && ['complete', 'lean', 'partial'].includes(opportunity.run.status)
  if (ran) {
    const agreed = opportunity.next_steps.filter((s) => s.agreed)
    return {
      next_step_agreed: agreed.length > 0,
      next_step_dated: agreed.some((s) => s.date.trim() !== ''),
      next_step_source: 'pass'
    }
  }
  if (commitments.length === 0) return { next_step_agreed: false, next_step_dated: false, next_step_source: 'none' }
  return {
    next_step_agreed: true,
    next_step_dated: commitments.some((c) => (c.due_hint ?? '').trim() !== ''),
    next_step_source: 'commitments'
  }
}

/** Metrics from a prepared transcript. Returns null when the text holds no utterance lines at all. */
export function computeCallMetrics(transcript: string, nextStep: ReturnType<typeof nextStepFrom>): CallMetrics | null {
  const turns = parseTurns(transcript)
  if (turns.length === 0) return null
  const you = turns.filter((t) => t.side === 'you')
  const wordsYou = you.reduce((n, t) => n + t.words, 0)
  const wordsOthers = turns.filter((t) => t.side === 'them').reduce((n, t) => n + t.words, 0)
  const attributed = wordsYou + wordsOthers
  const q = countQuestions(you.map((t) => t.text))
  const mono = longestMonologue(turns)
  const cut = interruptions(turns)
  return {
    talk_ratio_you: attributed > 0 ? Math.round((wordsYou / attributed) * 1000) / 1000 : null,
    words_you: wordsYou,
    words_others: wordsOthers,
    unattributed_share: Math.round((turns.filter((t) => t.side === 'unknown').length / turns.length) * 1000) / 1000,
    questions_you: q.total,
    open_questions_you: q.open,
    longest_monologue_you_words: mono.words,
    longest_monologue_you_seconds: mono.seconds,
    interruptions_by_you: cut ? cut.byYou : null,
    interruptions_of_you: cut ? cut.ofYou : null,
    ...nextStep
  }
}
