import { evidenceOf } from './adapt'
import { chronological, isAnalysed, type CallInsight, type Evidence } from './types'

/** Visible thresholds behind every focus area; the views print them next to the numbers. */
export const COACHING_THRESHOLDS = {
  talkRatioMax: 0.6,
  openQuestionShareMin: 0.3,
  datedNextStepRateMin: 0.6,
  longMonologueSeconds: 120,
  minCalls: 3,
  minThemeCalls: 2,
  window: 5
} as const

export const THEME_LABEL: Record<string, string> = {
  discovery: 'Discovery questions',
  objection_handling: 'Handling objections',
  next_step: 'Securing the next step',
  listening: 'Listening and space',
  pricing: 'Talking about price',
  closing: 'Closing',
  stakeholders: 'Reaching the decision makers',
  other: 'Other points to work on'
}

export interface TrendPoint {
  file: string
  date: string
  title: string
  value: number
}

export interface Windowed {
  recent: number | null
  previous: number | null
}

export interface MomentRow {
  theme: string
  moment: string
  whatHappened: string
  betterAlternative: string
  why: string
  /** The user's own words; context is the line from the other side that set the moment up. */
  evidence: Evidence
  context: string
}

export interface ThemeRow {
  theme: string
  label: string
  calls: number
  moments: MomentRow[]
}

export interface FocusArea {
  id: string
  title: string
  /** The rule and the numbers it fired on. */
  why: string
  practice: string
  callsAffected: number
  callsConsidered: number
  evidence: Evidence[]
}

export interface CoachingModel {
  callsWithMetrics: number
  analysedCalls: number
  totalCalls: number
  lowData: boolean
  talkRatio: TrendPoint[]
  questions: TrendPoint[]
  openShare: TrendPoint[]
  monologueSeconds: TrendPoint[]
  nextStep: Array<{ file: string; date: string; title: string; agreed: boolean; dated: boolean }>
  windows: { talkRatio: Windowed; questions: Windowed; nextStepRate: Windowed }
  themes: ThemeRow[]
  focus: FocusArea[]
  perCall: Array<{ call: CallInsight; moments: MomentRow[] }>
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

function windowed(values: number[], size: number): Windowed {
  const recent = values.slice(-size)
  const previous = values.slice(-2 * size, -size)
  return { recent: mean(recent), previous: previous.length >= 2 ? mean(previous) : null }
}

const point = (c: CallInsight, value: number): TrendPoint => ({ file: c.file, date: c.date, title: c.title, value })

const PRACTICE: Record<string, string> = {
  'talk-ratio': 'Ask one more question before presenting, then let the answer finish. Aim to listen for about half of the call.',
  'next-step': 'Close every call by proposing a specific next step with a date, and wait for the other side to confirm it.',
  'open-questions': 'Open discovery with "what", "how" and "tell me about" questions and follow each answer with "what else?".',
  monologue: 'Stop after about a minute of talking and check in with a question.'
}

export function buildCoaching(unordered: readonly CallInsight[]): CoachingModel {
  const calls = chronological(unordered)
  const T = COACHING_THRESHOLDS
  const withMetrics = calls.filter((c) => c.metrics && (c.metrics.words_you + c.metrics.words_others) > 0)
  const sales = withMetrics.filter((c) => c.category === 'sales')

  const talk = withMetrics.filter((c) => c.metrics!.talk_ratio_you !== null)
  const talkRatio = talk.map((c) => point(c, c.metrics!.talk_ratio_you!))
  const questions = withMetrics.map((c) => point(c, c.metrics!.questions_you))
  const openShare = withMetrics.filter((c) => c.metrics!.questions_you > 0).map((c) => point(c, c.metrics!.open_questions_you / c.metrics!.questions_you))
  const monologueSeconds = withMetrics.filter((c) => c.metrics!.longest_monologue_you_seconds !== null).map((c) => point(c, c.metrics!.longest_monologue_you_seconds!))
  const nextStep = sales.map((c) => ({ file: c.file, date: c.date, title: c.title, agreed: c.metrics!.next_step_agreed, dated: c.metrics!.next_step_dated }))

  // Moments by theme (the user's own conduct only; the schema holds no one else's).
  const themes = new Map<string, ThemeRow>()
  const rowsOf = (c: CallInsight): MomentRow[] =>
    c.moments.map((m) => ({
      theme: m.theme,
      moment: m.moment,
      whatHappened: m.what_happened,
      betterAlternative: m.better_alternative,
      why: m.why,
      evidence: evidenceOf(c, m.quote),
      context: m.context_quote
    }))
  const perCall = calls.filter(isAnalysed).map((call) => ({ call, moments: rowsOf(call) }))
  for (const { call, moments } of perCall) {
    for (const m of moments) {
      const t = themes.get(m.theme) ?? { theme: m.theme, label: THEME_LABEL[m.theme] ?? THEME_LABEL.other, calls: 0, moments: [] }
      if (!t.moments.some((x) => x.evidence.meeting === call.file)) t.calls++
      t.moments.push(m)
      themes.set(m.theme, t)
    }
  }
  const themeRows = [...themes.values()].sort((a, b) => b.calls - a.calls || b.moments.length - a.moments.length || a.theme.localeCompare(b.theme))

  // Focus candidates. score = how many calls the rule fired on; a recent call adds one (recency).
  const lastFiles = new Set(calls.slice(-3).map((c) => c.file))
  const candidates: Array<FocusArea & { score: number }> = []
  for (const t of themeRows) {
    if (t.calls < T.minThemeCalls) continue
    const latest = t.moments[t.moments.length - 1]
    const recent = t.moments.some((m) => lastFiles.has(m.evidence.meeting))
    candidates.push({
      id: `theme-${t.theme}`,
      title: t.label,
      why: `Flagged in ${t.calls} of ${perCall.length} analysed calls (rule: the same theme in at least ${T.minThemeCalls} calls).`,
      practice: latest.betterAlternative || PRACTICE[t.theme] || '',
      callsAffected: t.calls,
      callsConsidered: perCall.length,
      evidence: t.moments.slice(-3).map((m) => m.evidence),
      score: t.calls + (recent ? 1 : 0)
    })
  }
  if (withMetrics.length >= T.minCalls) {
    const over = talk.filter((c) => c.metrics!.talk_ratio_you! > T.talkRatioMax)
    if (talk.length >= T.minCalls && over.length / talk.length >= 0.4) {
      candidates.push({
        id: 'talk-ratio',
        title: 'Talk less, ask more',
        why: `You spoke more than ${Math.round(T.talkRatioMax * 100)}% of the attributed words in ${over.length} of ${talk.length} calls (rule: at least 40% of calls above ${Math.round(T.talkRatioMax * 100)}%).`,
        practice: PRACTICE['talk-ratio'],
        callsAffected: over.length,
        callsConsidered: talk.length,
        evidence: [],
        score: over.length + (over.some((c) => lastFiles.has(c.file)) ? 1 : 0)
      })
    }
    const totalQ = withMetrics.reduce((n, c) => n + c.metrics!.questions_you, 0)
    const openQ = withMetrics.reduce((n, c) => n + c.metrics!.open_questions_you, 0)
    if (totalQ >= 6 && openQ / totalQ < T.openQuestionShareMin) {
      const low = withMetrics.filter((c) => c.metrics!.questions_you > 0 && c.metrics!.open_questions_you / c.metrics!.questions_you < T.openQuestionShareMin)
      candidates.push({
        id: 'open-questions',
        title: 'Ask more open questions',
        why: `${openQ} of your ${totalQ} questions were clearly open (${Math.round((openQ / totalQ) * 100)}%; rule: below ${Math.round(T.openQuestionShareMin * 100)}% across at least 6 questions).`,
        practice: PRACTICE['open-questions'],
        callsAffected: low.length,
        callsConsidered: withMetrics.length,
        evidence: [],
        score: low.length
      })
    }
    const long = withMetrics.filter((c) => (c.metrics!.longest_monologue_you_seconds ?? 0) >= T.longMonologueSeconds)
    if (long.length >= T.minThemeCalls) {
      candidates.push({
        id: 'monologue',
        title: 'Shorten your longest stretches',
        why: `Your longest uninterrupted stretch passed ${T.longMonologueSeconds} seconds in ${long.length} of ${withMetrics.length} calls.`,
        practice: PRACTICE.monologue,
        callsAffected: long.length,
        callsConsidered: withMetrics.length,
        evidence: [],
        score: long.length
      })
    }
  }
  if (sales.length >= T.minCalls) {
    const missing = sales.filter((c) => !c.metrics!.next_step_dated)
    const rate = 1 - missing.length / sales.length
    if (rate < T.datedNextStepRateMin) {
      candidates.push({
        id: 'next-step',
        title: 'Leave every call with a dated next step',
        why: `${sales.length - missing.length} of ${sales.length} sales calls ended with an agreed, dated next step (rule: below ${Math.round(T.datedNextStepRateMin * 100)}%).`,
        practice: PRACTICE['next-step'],
        callsAffected: missing.length,
        callsConsidered: sales.length,
        evidence: [],
        score: missing.length + (missing.some((c) => lastFiles.has(c.file)) ? 1 : 0)
      })
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  const focus = candidates.slice(0, 3).map(({ score: _score, ...f }) => f)

  return {
    callsWithMetrics: withMetrics.length,
    analysedCalls: perCall.length,
    totalCalls: calls.length,
    lowData: withMetrics.length < T.minCalls,
    talkRatio,
    questions,
    openShare,
    monologueSeconds,
    nextStep,
    windows: {
      talkRatio: windowed(talkRatio.map((p) => p.value), T.window),
      questions: windowed(questions.map((p) => p.value), T.window),
      nextStepRate: windowed(nextStep.map((n) => (n.dated ? 1 : 0)), T.window)
    },
    themes: themeRows,
    focus,
    perCall
  }
}
