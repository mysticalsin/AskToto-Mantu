import { useMemo, useState, type ReactNode } from 'react'
import type { Deal } from '../../types/data'
import { assessDeal, COLD_DAYS, COOLING_DAYS, RISK_HIGH_AT, RISK_MEDIUM_AT, type DealAssessment } from '../../lib/opportunity/dealRisk'
import { decisionPicture, type PictureFact } from '../../lib/opportunity/picture'
import { isAnalysed, type CallInsight } from '../../lib/opportunity/types'
import { evidenceOf } from '../../lib/opportunity/adapt'
import { CoverageNote, EmptyNote, EvidenceLine, Pill, SectionTitle } from './parts'
import { card } from './style'

const LEVEL: Record<DealAssessment['level'], { tone: 'good' | 'warn' | 'bad' | 'neutral'; label: string }> = {
  high: { tone: 'bad', label: 'High risk' },
  medium: { tone: 'warn', label: 'Medium risk' },
  low: { tone: 'good', label: 'Low risk' },
  unknown: { tone: 'neutral', label: 'Not assessed' },
  closed: { tone: 'neutral', label: 'Closed' }
}
const RESOLVED = { resolved: ['good', 'Resolved'], partly: ['warn', 'Partly resolved'], open: ['bad', 'Open'], unclear: ['neutral', 'Unclear'] } as const
const POSITION: Record<string, string> = { incumbent: 'Incumbent', evaluating: 'Being evaluated', preferred: 'Preferred by them', dismissed: 'Dismissed', unknown: 'Mentioned' }

type DealLike = Pick<Deal, 'bid_id' | 'outcome' | 'win_likelihood_band' | 'commitments' | 'meetings'>

export function DealIntelligence({ deal, calls, now }: { deal: DealLike; calls: readonly CallInsight[]; now: number }) {
  const mine = useMemo(() => calls.filter((c) => c.dealBid === deal.bid_id && c.category === 'sales'), [calls, deal.bid_id])
  const assessment = useMemo(() => assessDeal(deal, mine, now), [deal, mine, now])
  const picture = useMemo(() => decisionPicture(mine), [mine])
  const analysed = mine.filter(isAnalysed)
  const lean = analysed.length > 0 && analysed.every((c) => c.status !== 'complete')
  const level = LEVEL[assessment.level]

  return (
    <section className="space-y-4" aria-label="Risk on this deal">
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-semibold text-white/90">Risk on this deal</h3>
            {assessment.level !== 'unknown' && <Pill tone={level.tone}>{level.label}</Pill>}
          </div>
          <CoverageNote calls={mine} />
        </div>
        {lean && (
          <p className="mt-2 text-xs text-amber-200/80" role="status">
            Only a shorter analysis ran on this deal, so the decision process and competitors were not looked at. Gaps below are not evidence that they do not exist.
          </p>
        )}

        {assessment.level === 'unknown' && <p className="mt-2 text-xs text-white/60">{assessment.action?.action}</p>}
        {assessment.level !== 'unknown' && assessment.action && (
          <div className="mt-4 rounded-lg border border-mantu/30 bg-mantu/10 p-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-mantu-light">What to do next</div>
            <p className="mt-1 text-sm font-medium leading-snug text-white/90">{assessment.action.action}</p>
            <p className="mt-2 text-xs leading-relaxed text-white/60">{assessment.action.rule}</p>
            <div className="mt-2 space-y-2">
              {assessment.action.evidence.slice(0, 2).map((e) => (
                <EvidenceLine key={`${e.meeting}-${e.quote}`} evidence={e} />
              ))}
            </div>
          </div>
        )}
      </div>

      {assessment.factors.length > 0 && <RiskFactors assessment={assessment} />}

      {analysed.length > 0 && (
        <>
          <PicturePanel picture={picture} />
          <Objections calls={analysed} />
          <Competitors calls={analysed} />
          <SignalsAndSteps calls={analysed} />
        </>
      )}
    </section>
  )
}

function RiskFactors({ assessment }: { assessment: DealAssessment }) {
  return (
    <div className={card}>
      <SectionTitle hint={`How the level is set: the points below add up; ${RISK_MEDIUM_AT}+ is medium, ${RISK_HIGH_AT}+ is high. A level is a reading order for you, not a probability. Quiet deals count from ${COOLING_DAYS} days (${COLD_DAYS} for double).`}>
        Why this level ({assessment.points} point{assessment.points === 1 ? '' : 's'})
      </SectionTitle>
      <ul className="space-y-3">
        {assessment.factors.map((f) => (
          <li key={f.id} className="rounded-lg border border-white/5 bg-black/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-white/85">{f.label}</span>
              <Pill tone="neutral">+{f.points}</Pill>
            </div>
            <p className="mt-1 text-xs text-white/60">Why: {f.rule}</p>
            <div className="mt-2 space-y-2">
              {f.evidence.slice(0, 2).map((e) => (
                <EvidenceLine key={`${e.meeting}-${e.quote}`} evidence={e} />
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Fact({ label, fact, attempted }: { label: string; fact: PictureFact | null; attempted: boolean }) {
  return (
    <div className="rounded-lg border border-white/5 bg-black/20 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-white/60">{label}</div>
      {fact ? (
        <>
          <p className="mt-1 text-sm leading-snug text-white/85">{fact.statement}</p>
          <div className="mt-2">
            <EvidenceLine evidence={fact.evidence} said={fact.statement} />
          </div>
        </>
      ) : (
        <p className="mt-1 text-xs text-white/60">{attempted ? 'Not stated in any analysed call.' : 'Not analysed (short analysis only).'}</p>
      )}
    </div>
  )
}

function PicturePanel({ picture }: { picture: ReturnType<typeof decisionPicture> }) {
  const buyers = picture.roles.filter((r) => r.stance === 'economic_buyer')
  const others = picture.roles.filter((r) => r.stance !== 'economic_buyer')
  return (
    <div className={card}>
      <SectionTitle hint="Filled only from what was said on calls. Roles, never people: nobody is rated.">Decision process</SectionTitle>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-white/5 bg-black/20 p-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-white/60">Who decides, by role</div>
          {picture.roles.length === 0 ? (
            <p className="mt-1 text-xs text-white/60">{picture.attempted ? 'No decision maker named in any analysed call.' : 'Not analysed (short analysis only).'}</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {[...buyers, ...others].map((r) => (
                <li key={r.role}>
                  <div className="flex items-center gap-2 text-sm text-white/85">
                    {r.role}
                    <Pill tone={r.stance === 'economic_buyer' ? 'brand' : 'neutral'}>{r.stance.replace(/_/g, ' ')}</Pill>
                  </div>
                  <EvidenceLine evidence={r.evidence} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <Fact label="Pain" fact={picture.pain} attempted={picture.attempted} />
        <Fact label="Target outcome (metrics)" fact={picture.metrics} attempted={picture.attempted} />
        <Fact label="Budget" fact={picture.budget} attempted={picture.attempted} />
        <Fact label="Timeline" fact={picture.timeline} attempted={picture.attempted} />
        <div className="rounded-lg border border-white/5 bg-black/20 p-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-white/60">Decision criteria</div>
          {picture.criteria.length === 0 ? (
            <p className="mt-1 text-xs text-white/60">{picture.attempted ? 'No criteria stated.' : 'Not analysed (short analysis only).'}</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {picture.criteria.map((c) => (
                <li key={c.statement}>
                  <p className="text-sm text-white/85">{c.statement}</p>
                  <EvidenceLine evidence={c.evidence} said={c.statement} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

function Objections({ calls }: { calls: readonly CallInsight[] }) {
  const rows = calls.flatMap((c) => c.objections.map((o) => ({ c, o })))
  return (
    <div className={card}>
      <SectionTitle hint="What they pushed back on, how you answered and whether it settled.">Objections</SectionTitle>
      {rows.length === 0 ? (
        <EmptyNote>No objection recorded in the analysed calls.</EmptyNote>
      ) : (
        <ul className="space-y-3">
          {rows.map(({ c, o }) => {
            const [tone, label] = RESOLVED[o.resolved]
            return (
              <li key={`${c.file}-${o.quote}`} className="rounded-lg border border-white/5 bg-black/20 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-white/85">{o.objection}</span>
                  <Pill tone="neutral">{o.category}</Pill>
                  <Pill tone={tone}>{label}</Pill>
                </div>
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <EvidenceLine evidence={evidenceOf(c, o.quote)} said={o.objection} label="They said" />
                  {o.response ? (
                    <div>
                      <p className="text-xs leading-relaxed text-white/60">How you handled it: {o.response}</p>
                      {o.response_quote && <EvidenceLine evidence={evidenceOf(c, o.response_quote)} said={o.response} label="You said" />}
                    </div>
                  ) : (
                    <p className="text-xs text-white/60">Not answered on this call.</p>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function Competitors({ calls }: { calls: readonly CallInsight[] }) {
  const rows = calls.flatMap((c) => c.competitors.map((k) => ({ c, k })))
  const asked = calls.some((c) => c.tier === 'full')
  return (
    <div className={card}>
      <SectionTitle>Competitors</SectionTitle>
      {rows.length === 0 ? (
        <EmptyNote>{asked ? 'No competitor named in the analysed calls.' : 'Competitors were not analysed (short analysis only).'}</EmptyNote>
      ) : (
        <ul className="space-y-3">
          {rows.map(({ c, k }) => (
            <li key={`${c.file}-${k.name}`} className="rounded-lg border border-white/5 bg-black/20 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-white/85">{k.name}</span>
                <Pill tone={k.position === 'preferred' ? 'bad' : k.position === 'incumbent' ? 'warn' : 'neutral'}>{POSITION[k.position]}</Pill>
              </div>
              {k.context && <p className="mt-1 text-xs text-white/60">{k.context}</p>}
              <div className="mt-2">
                <EvidenceLine evidence={evidenceOf(c, k.quote)} said={k.context} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Col({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-white/60">{title}</div>
      <div className="space-y-2">{children}</div>
    </div>
  )
}

function SignalsAndSteps({ calls }: { calls: readonly CallInsight[] }) {
  const [all, setAll] = useState(false)
  const signals = calls.flatMap((c) => c.signals.map((s) => ({ c, s })))
  const steps = calls.flatMap((c) => c.nextSteps.map((n) => ({ c, n })))
  const buying = signals.filter((x) => x.s.kind === 'buying')
  const risk = signals.filter((x) => x.s.kind === 'risk')
  const cut = (xs: typeof signals) => (all ? xs : xs.slice(0, 3))
  return (
    <div className={card}>
      <SectionTitle>Signals and next steps</SectionTitle>
      <div className="grid gap-5 md:grid-cols-3">
        <Col title="Buying signals">
          {buying.length === 0 && <p className="text-xs text-white/60">None recorded.</p>}
          {cut(buying).map(({ c, s }) => (
            <div key={`${c.file}-${s.quote}`}>
              <p className="text-sm text-white/80">{s.statement}</p>
              <EvidenceLine evidence={evidenceOf(c, s.quote)} said={s.statement} />
            </div>
          ))}
        </Col>
        <Col title="Risk signals">
          {risk.length === 0 && <p className="text-xs text-white/60">None recorded.</p>}
          {cut(risk).map(({ c, s }) => (
            <div key={`${c.file}-${s.quote}`}>
              <p className="text-sm text-white/80">{s.statement}</p>
              <EvidenceLine evidence={evidenceOf(c, s.quote)} said={s.statement} />
            </div>
          ))}
        </Col>
        <Col title="Next steps">
          {steps.length === 0 && <p className="text-xs text-white/60">None recorded.</p>}
          {(all ? steps : steps.slice(-3)).map(({ c, n }) => (
            <div key={`${c.file}-${n.quote}`}>
              <div className="flex flex-wrap items-center gap-2 text-sm text-white/80">
                {n.step}
                <Pill tone={n.agreed ? 'good' : 'warn'}>{n.agreed ? 'Agreed' : 'Not confirmed'}</Pill>
                {n.date && <Pill>{n.date}</Pill>}
              </div>
              <EvidenceLine evidence={evidenceOf(c, n.quote)} said={n.step} />
            </div>
          ))}
        </Col>
      </div>
      {(buying.length > 3 || risk.length > 3 || steps.length > 3) && (
        <button onClick={() => setAll((v) => !v)} className="mt-3 text-xs font-medium text-mantu-light hover:underline">
          {all ? 'Show fewer' : 'Show all'}
        </button>
      )}
    </div>
  )
}
