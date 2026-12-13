// Small shared parts of the opportunity and coaching views. Every claim the views make renders through
// EvidenceLine (verbatim quote + link to its source meeting) or says plainly that no evidence exists.
import { Link } from 'react-router-dom'
import type { ReactNode } from 'react'
import { slug } from '../../lib/slug'
import type { CallInsight, Evidence, RunStatus } from '../../lib/opportunity/types'

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">{children}</h2>
      {hint && <p className="mt-1 text-xs leading-relaxed text-white/40">{hint}</p>}
    </div>
  )
}

type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'brand'
const TONES: Record<Tone, string> = {
  neutral: 'bg-white/5 text-white/60',
  good: 'bg-emerald-500/15 text-emerald-300',
  warn: 'bg-amber-400/15 text-amber-200',
  bad: 'bg-rose-500/15 text-rose-300',
  brand: 'bg-mantu/20 text-mantu-light'
}

export function Pill({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${TONES[tone]}`}
    >
      {children}
    </span>
  )
}

/** The meeting a claim comes from, linked directly to its row in MeetingsView. */
export function MeetingLink({ evidence }: { evidence: Pick<Evidence, 'meeting' | 'date' | 'title'> }) {
  const label = [evidence.date, evidence.title].filter(Boolean).join(' · ') || evidence.meeting
  return (
    <Link
      to={`/meetings?highlight=${encodeURIComponent(slug(evidence.meeting))}`}
      title={`Open ${evidence.meeting} in Meetings`}
      className="font-mono text-[10px] text-mantu-light/80 hover:text-mantu-light hover:underline"
    >
      {label}
    </Link>
  )
}

/** A verbatim quote and its source meeting. An empty quote renders as "no quote", never as an invented one. */
export function EvidenceLine({ evidence, label }: { evidence: Evidence; label?: string }) {
  return (
    <figure className="rounded-md border-l-2 border-mantu/50 bg-black/20 px-3 py-2">
      {label && <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/40">{label}</div>}
      {evidence.quote ? (
        <blockquote className="text-xs italic leading-snug text-white/70">&ldquo;{evidence.quote}&rdquo;</blockquote>
      ) : (
        <div className="text-xs text-white/40">No verbatim quote recorded.</div>
      )}
      <figcaption className="mt-1">
        <MeetingLink evidence={evidence} />
      </figcaption>
    </figure>
  )
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-white/15 px-4 py-5 text-center text-xs leading-relaxed text-white/45" role="status">
      {children}
    </div>
  )
}

const STATUS_COPY: Record<RunStatus | 'not_run', { tone: Tone; label: string; detail: string }> = {
  complete: { tone: 'good', label: 'Fully analysed', detail: 'The focused pass ran with the full field set.' },
  lean: {
    tone: 'warn',
    label: 'Lean analysis',
    detail: 'Only the on-device model was available, so a reduced field set was analysed.'
  },
  partial: { tone: 'warn', label: 'Partly analysed', detail: 'Some of this call could not be analysed.' },
  skipped_no_provider: { tone: 'neutral', label: 'Not analysed', detail: 'No AI provider was available when this call was indexed.' },
  skipped_not_fit: { tone: 'neutral', label: 'Not analysed', detail: 'This call did not fit the on-device model on this Mac.' },
  failed: { tone: 'bad', label: 'Analysis failed', detail: 'The model returned something unusable twice.' },
  not_run: { tone: 'neutral', label: 'Not analysed yet', detail: 'This call was indexed before the opportunity analysis existed.' }
}

export function RunBadge({ call }: { call: Pick<CallInsight, 'status' | 'omitted'> }) {
  const c = STATUS_COPY[call.status]
  const omitted = call.omitted.length ? ` Not asked: ${call.omitted.map((o) => o.replace(/_/g, ' ')).join(', ')}.` : ''
  return (
    <Pill tone={c.tone} title={c.detail + omitted}>
      {c.label}
    </Pill>
  )
}

/** "N of M calls analysed" with the reasons the rest were not, so a thin view is never mistaken for a quiet pipeline. */
export function CoverageNote({ calls }: { calls: readonly CallInsight[] }) {
  const analysed = calls.filter((c) => ['complete', 'lean', 'partial'].includes(c.status))
  const lean = analysed.filter((c) => c.status !== 'complete').length
  const notRun = calls.filter((c) => c.status === 'not_run').length
  const other = calls.length - analysed.length - notRun
  return (
    <p className="text-xs leading-relaxed text-white/45" role="status">
      {analysed.length} of {calls.length} call{calls.length === 1 ? '' : 's'} analysed
      {lean > 0 && ` · ${lean} with the reduced on-device analysis`}
      {notRun > 0 && ` · ${notRun} indexed before the analysis existed (analysed when re-indexed)`}
      {other > 0 && ` · ${other} skipped or failed`}.
    </p>
  )
}
