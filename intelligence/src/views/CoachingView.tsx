import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import type { DashboardData } from '../types/data'
import { EmptyState } from '../components/EmptyState'
import { InsightCard } from '../components/InsightCard'
import { AnalysePast } from '../components/opportunity/AnalysePast'
import { CallCard, FocusCard } from '../components/opportunity/CoachingParts'
import { Trend } from '../components/opportunity/Trend'
import { CoverageNote, EmptyNote, SectionTitle } from '../components/opportunity/parts'
import { card, pct } from '../components/opportunity/style'
import { buildCoaching, COACHING_THRESHOLDS, THEME_LABEL, type Windowed } from '../lib/opportunity/coaching'
import { confidenceImpactScore } from '../lib/format'

interface Props {
  data: DashboardData
}

const ALL = 'all'
const CALLS_PAGE = 20

/** "Last 5 calls 58% · before 66%" — null windows say so instead of showing a made-up comparison. */
function windowText(w: Windowed, fmt: (v: number) => string): string {
  if (w.recent === null) return 'No data yet'
  return w.previous === null ? `Last ${COACHING_THRESHOLDS.window}: ${fmt(w.recent)} · no earlier window yet` : `Last ${COACHING_THRESHOLDS.window}: ${fmt(w.recent)} · before: ${fmt(w.previous)}`
}

/**
 * Coaching — about YOUR conduct only (a rule of the product: no scoring or ranking of colleagues or customers).
 * Every moment shows the line you said, the call it came from and a better alternative; every focus area names the
 * rule that fired and how many calls it fired on. Nothing here is a made-up score.
 */
export function CoachingView({ data }: Props) {
  const navigate = useNavigate()
  const calls = useMemo(() => data.calls ?? [], [data.calls])
  const model = useMemo(() => buildCoaching(calls), [calls])
  const [theme, setTheme] = useState<string>(ALL)
  const [showLegacy, setShowLegacy] = useState(false)
  const [shown, setShown] = useState(CALLS_PAGE)

  const callsNewestFirst = useMemo(
    () =>
      [...model.perCall]
        .filter((r) => theme === ALL || r.moments.some((m) => m.theme === theme))
        .sort((a, b) => b.call.date.localeCompare(a.call.date)),
    [model.perCall, theme]
  )
  const legacy = useMemo(
    () => [...data.coaching_insights].sort((a, b) => confidenceImpactScore(b.confidence, b.n_observations) - confidenceImpactScore(a.confidence, a.n_observations)),
    [data.coaching_insights]
  )
  const nextStepRate = model.nextStep.length ? model.nextStep.filter((n) => n.dated).length / model.nextStep.length : null

  if (calls.length === 0 && data.coaching_insights.length === 0) {
    return (
      <EmptyState
        title="Coaching"
        standfirst=""
        headline="No coaching from a transcript yet."
        body=""
      />
    )
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mb-6">
        <h1 className="text-2xl font-semibold text-white/95">Coaching</h1>
        <p className="mt-1 max-w-3xl text-sm text-white/60">
          What you could have said or done differently, from your own calls. It covers only your conduct: the line you said, the
          call it came from, and a better alternative. Nobody else is scored.
        </p>
        <div className="mt-2">
          <CoverageNote calls={calls} />
        </div>
        <div className="mt-3">
          <AnalysePast />
        </div>
      </motion.div>

      {calls.length === 0 ? (
        <EmptyNote>
          No sales or delivery call yet. Coaching appears after Métis indexes a call it recognises as sales or customer delivery.
          Recruiting and internal calls are never coached here.
        </EmptyNote>
      ) : (
        <>
          <section className="mb-8">
            <SectionTitle hint={`Chosen by fixed rules from your last calls: a theme flagged in at least ${COACHING_THRESHOLDS.minThemeCalls} calls, or a metric rule that needs at least ${COACHING_THRESHOLDS.minCalls} measured calls.`}>
              Your two focus areas
            </SectionTitle>
            {model.focus.length > 0 ? (
              <div className="grid gap-4 md:grid-cols-2">
                {model.focus.slice(0, 2).map((f, i) => (
                  <FocusCard key={f.id} area={f} rank={i} />
                ))}
              </div>
            ) : (
              <EmptyNote>
                {model.lowData
                  ? `Not enough measured calls yet: ${model.callsWithMetrics} of the ${COACHING_THRESHOLDS.minCalls} needed. Focus areas appear once there is enough to tell a habit from a one-off.`
                  : 'No focus area crosses its rule across your recent calls. Nothing to flag; the call-by-call list below still shows every recorded moment.'}
              </EmptyNote>
            )}
          </section>

          <section className="below-fold mb-8">
            <SectionTitle hint="Computed from the transcripts, no model involved. The last 30 calls, oldest on the left.">Trends</SectionTitle>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <Trend title="Your share of the talking" points={model.talkRatio} format={(v) => pct(v)} reference={COACHING_THRESHOLDS.talkRatioMax} referenceLabel={`${pct(COACHING_THRESHOLDS.talkRatioMax)} flag line`} max={1} />
              <Trend title="Questions you asked" points={model.questions} format={(v) => String(v)} />
              <Trend title="Open questions (share)" points={model.openShare} format={(v) => pct(v)} reference={COACHING_THRESHOLDS.openQuestionShareMin} referenceLabel={`${pct(COACHING_THRESHOLDS.openQuestionShareMin)} flag line`} max={1} />
              <Trend title="Longest stretch (seconds)" points={model.monologueSeconds} format={(v) => `${v}s`} reference={COACHING_THRESHOLDS.longMonologueSeconds} referenceLabel={`${COACHING_THRESHOLDS.longMonologueSeconds}s flag line`} />
            </div>
            <div className={`${card} mt-3 grid gap-4 md:grid-cols-3`}>
              <div>
                <div className="text-xs text-white/60">Talk ratio</div>
                <div className="mt-1 text-sm text-white/80">{windowText(model.windows.talkRatio, pct)}</div>
              </div>
              <div>
                <div className="text-xs text-white/60">Questions per call</div>
                <div className="mt-1 text-sm text-white/80">{windowText(model.windows.questions, (v) => v.toFixed(1))}</div>
              </div>
              <div>
                <div className="text-xs text-white/60">Sales calls ending with a dated next step</div>
                <div className="mt-1 text-sm text-white/80">
                  {nextStepRate === null ? 'No measured sales call yet' : `${model.nextStep.filter((n) => n.dated).length} of ${model.nextStep.length} (${pct(nextStepRate)})`}
                </div>
                <div className="mt-1 text-xs text-white/60">{windowText(model.windows.nextStepRate, pct)}</div>
              </div>
            </div>
            {model.lowData && model.callsWithMetrics > 0 && (
              <p className="mt-2 text-xs text-white/60">Only {model.callsWithMetrics} measured call{model.callsWithMetrics === 1 ? '' : 's'}: read these as anecdotes, not trends.</p>
            )}
          </section>

          <section className="below-fold mb-8">
            <SectionTitle>Recurring themes</SectionTitle>
            {model.themes.length === 0 ? (
              <EmptyNote>No coaching moment has been recorded yet.</EmptyNote>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setTheme(ALL)} className={pill(theme === ALL)}>All themes</button>
                {model.themes.map((t) => (
                  <button key={t.theme} onClick={() => setTheme(t.theme)} className={pill(theme === t.theme)}>
                    {t.label} <span className="ml-1 tabular-nums text-white/60">{t.calls} call{t.calls === 1 ? '' : 's'}</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="below-fold mb-10">
            <SectionTitle hint="Newest first. Open a call to see each moment with your words and a better alternative.">Call by call</SectionTitle>
            <div className="space-y-3">
              {callsNewestFirst.length === 0 ? (
                <EmptyNote>No analysed call matches this theme.</EmptyNote>
              ) : (
                callsNewestFirst.slice(0, shown).map((r) => (
                  <CallCard key={r.call.file} call={r.call} moments={theme === ALL ? r.moments : r.moments.filter((m) => m.theme === theme)} />
                ))
              )}
            </div>
            {callsNewestFirst.length > shown && (
              <button type="button" onClick={() => setShown((n) => n + CALLS_PAGE)} className="mt-3 text-sm font-semibold text-mantu-light hover:underline">
                Show {Math.min(CALLS_PAGE, callsNewestFirst.length - shown)} more
              </button>
            )}
            {theme !== ALL && <p className="mt-2 text-xs text-white/60">Filtered to: {THEME_LABEL[theme] ?? theme}.</p>}
          </section>
        </>
      )}

      {legacy.length > 0 && (
        <section className="below-fold">
          <button onClick={() => setShowLegacy((v) => !v)} aria-expanded={showLegacy} className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-white/60 hover:text-white/80">
            Earlier notes from the general extraction ({legacy.length})
            <span className="text-mantu-light">{showLegacy ? 'Hide' : 'Show'}</span>
          </button>
          {showLegacy && (
            <>
              <p className="mt-2 max-w-3xl text-xs leading-relaxed text-white/60">
                These come from the main extraction, not the focused coaching pass above. They are grouped by topic keywords, so treat the topic labels as
                a filing aid. Each links to the deal it came from.
              </p>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {legacy.map((insight, i) => (
                  <InsightCard key={insight.insight_id} insight={insight} index={i} onSelectDeal={(bid) => navigate(`/deals?bid=${bid}`)} />
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}

const pill = (active: boolean): string =>
  `rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
    active ? 'border-mantu bg-mantu text-white' : 'border-white/10 bg-white/5 text-white/60 hover:border-mantu/40 hover:text-white/90'
  }`

