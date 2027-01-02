import { DECISION_CATEGORY_LABELS } from '../../../../src/shared/brain-decision-labels'
import type { AccountDecisionSummary, ReasonGroup } from '../../lib/opportunity/decisions'
import { StatTile } from '../charts'
import { DecisionLines } from './DecisionLines'
import { EmptyNote, MeetingLink, SectionTitle } from './parts'
import { card } from './style'
import { shortDate } from '../../lib/dates'

const categoryLabel = (c: string): string => {
  const known = (DECISION_CATEGORY_LABELS as Record<string, string | undefined>)[c]
  if (known) return known
  const s = c.replace(/_/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function ReasonGroups({ title, groups, small = false }: { title: string; groups: ReasonGroup[]; small?: boolean }) {
  if (groups.length === 0) return null
  const total = groups.reduce((n, g) => n + g.reasons.length, 0)
  return (
    <div className={small ? 'mt-4' : 'mt-5'}>
      <h3 className={`mb-2 font-semibold uppercase tracking-wide ${small ? 'text-xs text-white/60' : 'text-xs text-white/60'}`}>
        {title} ({total})
      </h3>
      <div className="space-y-3">
        {groups.map((g) => (
          <div key={g.category} className="rounded-lg border border-white/5 bg-black/20 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-white/80">{categoryLabel(g.category)}</span>
              <span className="text-white/60">{g.reasons.length}</span>
            </div>
            <ul className="mt-2 space-y-2">
              {g.reasons.map((r, i) => (
                <li key={`${r.dealName}-${i}`} className="border-l-2 border-mantu/50 pl-3">
                  <p className="break-words text-xs text-white/85 [overflow-wrap:anywhere]">{r.reason}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-white/60">
                    <span>{r.dealName}</span>
                    <span>{shortDate(r.decidedOn)}</span>
                    {r.evidence.map((ref) => (
                      <MeetingLink key={ref} evidence={{ meeting: ref, date: '', title: '' }} />
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  )
}

/** What this customer's decided deals say: counts, median days to decision, one line per deal, and the reasons we gave. */
export function DecisionsSection({
  summary,
  unavailable,
  today
}: {
  summary: AccountDecisionSummary
  unavailable: boolean
  today: string
}) {
  const { counts } = summary
  const median = summary.medianDaysToDecision
  return (
    <div className={card} aria-label="Decisions">
      <SectionTitle>Decisions</SectionTitle>
      {unavailable ? (
        <EmptyNote>Decisions are not readable on this device yet.</EmptyNote>
      ) : (
        <>
          {summary.decided === 0 ? (
            <EmptyNote>No decisions recorded for this customer yet. Record one in Métis: History, Intelligence, then Record decision on the deal.</EmptyNote>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
              <StatTile label="Decided" value={summary.decided} />
              <StatTile label="Won" value={counts.won} />
              <StatTile
                label="Lost"
                value={counts.lost + counts.killed}
                hint={counts.killed > 0 ? `incl. ${counts.killed} killed` : undefined}
              />
              <StatTile label="No-bid" value={counts.no_bid} />
              <StatTile
                label="Median days to decision"
                value={
                  median === null
                    ? `needs 3 deals with known dates (${summary.datedDecisions} so far)`
                    : `${median} ${median === 1 ? 'day' : 'days'}`
                }
              />
            </div>
          )}
          {summary.perDeal.length > 0 && (
            <div className="mt-5">
              <DecisionLines rows={summary.perDeal} today={today} />
            </div>
          )}
          <ReasonGroups title="Why we win" groups={summary.whyWin} />
          <ReasonGroups title="Why we lose" groups={summary.whyLose} />
          <ReasonGroups title="Why we no-bid" groups={summary.noBid} small />
        </>
      )}
    </div>
  )
}
