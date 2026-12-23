import type { DecisionRow } from '../../lib/opportunity/decisions'
import { Pill } from './parts'
import { shortDate } from '../../lib/dates'

type Result = DecisionRow['result']

const RESULT: Record<Result, { label: string; tone: 'good' | 'bad' | 'warn' | 'neutral'; color: string | null }> = {
  won: { label: 'Won', tone: 'good', color: 'var(--color-band-positive)' },
  lost: { label: 'Lost', tone: 'bad', color: 'var(--color-band-negative)' },
  killed: { label: 'Killed', tone: 'bad', color: 'var(--color-band-negative)' },
  no_bid: { label: 'No-bid', tone: 'warn', color: 'var(--color-band-stalled)' },
  open: { label: 'Open', tone: 'neutral', color: null }
}

const DAY_MS = 86_400_000
const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / DAY_MS
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

interface Track {
  /** Position of each meeting day, 0 to 100. */
  dots: Array<{ day: string; at: number }>
  /** Whole days from the start to the end of the line; null when there is no start date. */
  span: number | null
}

/** A deal marked won or lost before decisions existed: closed, but no recorded date to draw it up to. */
const isLegacyClose = (row: DecisionRow): boolean => row.result !== 'open' && row.decidedOn === null

/** Lay a deal out on its line: from the opened date (else the first meeting) to the decision (else today). A legacy
 *  close has no decision date, so its dots span the meetings themselves and nothing is stretched towards today. */
function layout(row: DecisionRow, today: string): Track {
  const start = row.openedOn ?? row.meetingDays[0] ?? null
  if (!start) return { dots: row.meetingDays.map((day) => ({ day, at: 0 })), span: null }
  const from = dayNumber(start)
  const end = isLegacyClose(row) ? (row.meetingDays[row.meetingDays.length - 1] ?? start) : (row.decidedOn ?? today)
  const span = dayNumber(end) - from
  const at = (day: string) => (span > 0 ? Math.min(100, Math.max(0, ((dayNumber(day) - from) / span) * 100)) : 0)
  return { dots: row.meetingDays.map((day) => ({ day, at: Math.round(at(day) * 10) / 10 })), span: Math.round(span) }
}

function durationLabel(row: DecisionRow, t: Track): string {
  if (isLegacyClose(row)) return 'no decision recorded'
  if (row.result === 'open') return t.span === null || t.span < 0 ? 'open, days unknown' : `open, ${plural(t.span, 'day')} so far`
  return row.daysToDecision === null ? 'days unknown' : plural(row.daysToDecision, 'day')
}

/** One horizontal line per deal, like a pipeline run: a dot for every meeting, an end marker for the result. */
export function DecisionLines({ rows, today }: { rows: readonly DecisionRow[]; today: string }) {
  if (rows.length === 0) return null
  return (
    <ul className="space-y-3">
      {rows.map((row, i) => {
        const r = RESULT[row.result]
        const t = layout(row, today)
        const duration = durationLabel(row, t)
        const summary = `${row.dealName}: ${r.label.toLowerCase()}, ${duration}, ${plural(row.meetingDays.length, 'meeting')}`
        const markerColor = r.color ?? 'rgba(255,255,255,0.5)'
        return (
          <li key={`${row.dealName}-${i}`} aria-label={summary} className="rounded-lg border border-white/5 bg-black/20 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words text-xs font-medium text-white/85 [overflow-wrap:anywhere]">{row.dealName}</span>
              <Pill tone={r.tone}>{r.label}</Pill>
              <span className="text-xs text-white/50">{duration}</span>
            </div>
            <div className="relative mx-2 mt-3 h-3" aria-hidden="true">
              <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/15" />
              {t.dots.map((d, j) => (
                <span
                  key={`${d.day}-${j}`}
                  data-dot="meeting"
                  title={shortDate(d.day, today)}
                  className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-mantu-light"
                  style={{ left: `${d.at}%` }}
                />
              ))}
              {!isLegacyClose(row) && (
                <span
                  data-end={row.result}
                  className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2"
                  style={{ left: '100%', borderColor: markerColor, background: r.color ?? 'transparent' }}
                />
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
