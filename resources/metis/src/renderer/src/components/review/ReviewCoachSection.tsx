import { useRef, useState } from 'react'
import { Check, CircleDashed, Minus, TriangleAlert } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { speechLines } from '@shared/live-coach/pace'
import { buildScorecard, type ScoreLevel, type ScoreRow } from '@shared/live-coach/scorecard'
import type { CaptureItem } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import { actionItemFor, agendaLineFor, emailDraftFor, teamsMessageFor } from '../live-coach/action-cards'

export interface ReviewCoachSectionProps {
  lines: readonly TranscriptLine[]
  startedAt: number
  savedPath: string | null
  meetingTitle: string | null
  coach: Pick<CoachState, 'checklist' | 'captures'> | null
  /** False when the person's coach switch or the organisation's switch is off. */
  enabled: boolean
  youLabel: string
  canDraftEmail: boolean
  onDraftEmail(payload: { subject: string; body: string }): Promise<{ ok: boolean; error?: string }>
  onSaveAction(item: { text: string; owner: string | null; dueText: string | null }): Promise<boolean>
  onJumpTo?(t: number): void
  farSideCaptured?: boolean
}

type ActionKey = 'draft' | 'email' | 'teams' | 'save' | 'agenda'
type Result = { phase: 'working' | 'done' | 'error'; message: string }
type Outcome = { ok: boolean; message: string }

const LEVEL_ICON = { strong: Check, ok: Minus, work: TriangleAlert, none: CircleDashed } satisfies Record<
  ScoreLevel,
  typeof Check
>
const LEVEL_TONE: Record<ScoreLevel, string> = {
  strong: 'text-[var(--color-success)]',
  ok: 'text-[color:var(--color-ink-2)]',
  work: 'text-[var(--color-warn)]',
  none: 'text-[color:var(--color-ink-3)]'
}
const MAX_QUOTE_SHOWN = 160
const BUTTON =
  'no-drag cl-focus inline-flex items-center rounded-full bg-white/[0.06] px-2.5 py-1 text-[12px] font-medium text-[color:var(--color-ink)] hover:bg-white/[0.1] disabled:opacity-50'
const HEADING = 'text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]'

/** mm:ss from the start of the call, the way the transcript is read. */
function elapsed(t: number, base: number): string {
  const total = Math.max(0, Math.round((t - base) / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

const clipped = (quote: string): string =>
  quote.length > MAX_QUOTE_SHOWN ? `${quote.slice(0, MAX_QUOTE_SHOWN - 3).trimEnd()}...` : quote

async function copyText(text: string): Promise<Outcome> {
  await navigator.clipboard.writeText(text)
  return { ok: true, message: LIVE_COACH_COPY.actions.copied }
}

/**
 * The call scorecard in Review: six rows tied to quotes, one tip, and the commitments as cards. Every row points at a
 * line that was said. Every action waits for a click; the email action only makes a draft.
 */
export function ReviewCoachSection(p: ReviewCoachSectionProps): JSX.Element | null {
  const [results, setResults] = useState<Record<string, Result>>({})
  const busy = useRef(new Set<string>())
  const speech = speechLines(p.lines)
  if (!p.enabled || speech.length === 0) return null

  const copy = LIVE_COACH_COPY
  const base = p.startedAt > 0 ? p.startedAt : speech[0].t
  const card = buildScorecard({
    lines: p.lines,
    meetingStartMs: p.startedAt,
    ...(p.coach ? { coach: p.coach } : {}),
    ...(p.farSideCaptured === undefined ? {} : { farSideCaptured: p.farSideCaptured })
  })

  const perform = async (key: string, work: () => Promise<Outcome>): Promise<void> => {
    if (busy.current.has(key)) return
    busy.current.add(key)
    setResults((prev) => ({ ...prev, [key]: { phase: 'working', message: '' } }))
    let outcome: Outcome
    try {
      outcome = await work()
    } catch {
      outcome = { ok: false, message: copy.actions.failed }
    }
    busy.current.delete(key)
    setResults((prev) => ({ ...prev, [key]: { phase: outcome.ok ? 'done' : 'error', message: outcome.message } }))
  }

  const jump = (evidence: { quote: string; t: number }): JSX.Element =>
    p.onJumpTo ? (
      <button
        type="button"
        data-score-jump
        aria-label={copy.scorecard.jump.replace('{time}', elapsed(evidence.t, base))}
        onClick={() => p.onJumpTo?.(evidence.t)}
        className={BUTTON}
      >
        {elapsed(evidence.t, base)}
      </button>
    ) : (
      <span className="text-[12px] text-[color:var(--color-ink-3)]">{elapsed(evidence.t, base)}</span>
    )

  const rowView = (r: ScoreRow): JSX.Element => {
    const Icon = LEVEL_ICON[r.level]
    return (
      <li key={r.id} data-score-row={r.id} className="flex flex-col gap-1 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[color:var(--color-ink)]">
            {copy.scorecard.dimensions[r.id]}
          </span>
          <span className={`inline-flex items-center gap-1 text-[12px] ${LEVEL_TONE[r.level]}`}>
            <Icon size={13} aria-hidden="true" />
            {copy.scorecard.levels[r.level]}
          </span>
        </div>
        <p className="m-0 text-[12px] text-[color:var(--color-ink-2)]">{r.note}</p>
        {r.evidence && (
          <div className="flex items-start justify-between gap-2">
            <q className="text-[12px] italic text-[color:var(--color-ink-2)]">{clipped(r.evidence.quote)}</q>
            {jump(r.evidence)}
          </div>
        )}
      </li>
    )
  }

  const actionButton = (key: string, kind: ActionKey, label: string, work: () => Promise<Outcome>): JSX.Element => {
    const phase = results[key]?.phase
    return (
      <button
        key={kind}
        type="button"
        data-action={kind}
        disabled={phase === 'working' || (kind === 'draft' && phase === 'done')}
        onClick={() => void perform(key, work)}
        className={BUTTON}
      >
        {label}
      </button>
    )
  }

  const commitmentView = (c: CaptureItem, index: number): JSX.Element => {
    const at = (kind: ActionKey): string => `${index}:${kind}`
    const draft = (): Promise<Outcome> =>
      p.onDraftEmail(emailDraftFor(c, p.meetingTitle)).then((r) => ({
        ok: r.ok,
        message: r.ok ? copy.actions.draftDone : r.error || copy.actions.failed
      }))
    const email = (): Promise<Outcome> => {
      const { subject, body } = emailDraftFor(c, p.meetingTitle)
      return copyText(`${subject}\n\n${body}`)
    }
    const save = (): Promise<Outcome> =>
      p.onSaveAction(actionItemFor(c, p.youLabel)).then((ok) => ({
        ok,
        message: ok ? copy.actions.saved : copy.actions.failed
      }))
    const who = c.by === 'you' ? p.youLabel : c.by === 'them' ? copy.actions.byThem : null
    const shown = (['draft', 'email', 'teams', 'save', 'agenda'] as const).flatMap((kind) => {
      const result = results[at(kind)]
      return result && result.message ? [{ kind, ...result }] : []
    })
    return (
      <li key={`${c.t}:${c.text}`} data-commitment-card className="flex flex-col gap-1.5 py-2">
        <div className="text-[13px] text-[color:var(--color-ink)]">
          {who && <span className="font-medium">{who}: </span>}
          {c.text}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {p.canDraftEmail
            ? actionButton(at('draft'), 'draft', copy.actions.draftEmail, draft)
            : actionButton(at('email'), 'email', copy.actions.copyEmail, email)}
          {actionButton(at('teams'), 'teams', copy.actions.copyTeams, () => copyText(teamsMessageFor(c)))}
          {p.savedPath !== null && actionButton(at('save'), 'save', copy.actions.saveAction, save)}
          {actionButton(at('agenda'), 'agenda', copy.actions.copyAgenda, () => copyText(agendaLineFor(c)))}
        </div>
        {shown.map((r) => (
          <span
            key={r.kind}
            role="status"
            aria-live="polite"
            className={`text-[12px] ${r.phase === 'error' ? 'text-[var(--color-warn)]' : 'text-[color:var(--color-ink-2)]'}`}
          >
            {r.message}
          </span>
        ))}
      </li>
    )
  }

  return (
    <section
      aria-label={copy.scorecard.title}
      data-coach-review
      className="rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-3 py-2.5"
    >
      <div className={`mb-1 ${HEADING}`}>{copy.scorecard.title}</div>
      <ul className="m-0 flex list-none flex-col divide-y divide-[var(--color-hair-soft)] p-0">
        {card.rows.map(rowView)}
      </ul>
      {card.tip && (
        <div data-score-tip className="mt-2 flex flex-col gap-1 rounded-lg bg-white/[0.04] px-2.5 py-2">
          <div className={HEADING}>{copy.scorecard.tipHeading}</div>
          <p className="m-0 text-[13px] text-[color:var(--color-ink)]">{card.tip.text}</p>
          <div className="flex items-start justify-between gap-2">
            <q className="text-[12px] italic text-[color:var(--color-ink-2)]">{clipped(card.tip.evidence.quote)}</q>
            {jump(card.tip.evidence)}
          </div>
        </div>
      )}
      {card.commitments.length > 0 && (
        <div className="mt-2">
          <div className={HEADING}>{copy.actions.heading}</div>
          <ul className="m-0 flex list-none flex-col divide-y divide-[var(--color-hair-soft)] p-0">
            {card.commitments.map(commitmentView)}
          </ul>
          <p className="m-0 mt-1 text-[11px] text-[color:var(--color-ink-3)]">{copy.actions.note}</p>
        </div>
      )}
    </section>
  )
}
