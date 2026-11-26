import { useState } from 'react'
import { motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import { COACHING_THRESHOLDS, THEME_LABEL, type FocusArea, type MomentRow } from '../../lib/opportunity/coaching'
import type { CallInsight } from '../../lib/opportunity/types'
import { EmptyNote, EvidenceLine, MeetingLink, Pill, RunBadge } from './parts'
import { card, pct } from './style'

export function FocusCard({ area, rank }: { area: FocusArea; rank: number }) {
  return (
    <motion.article
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0, transition: { delay: rank * 0.07, duration: 0.3 } }}
      className={`${card} flex flex-col gap-3 shadow-lg shadow-black/20`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-mantu-light">Focus {rank + 1}</span>
        <Pill tone="neutral" title={`Seen in ${area.callsAffected} of ${area.callsConsidered} calls considered by this rule`}>
          {area.callsAffected} of {area.callsConsidered} calls
        </Pill>
      </div>
      <h3 className="text-base font-semibold text-white/90">{area.title}</h3>
      <p className="text-xs leading-relaxed text-white/50">{area.why}</p>
      {area.practice && (
        <div className="rounded-lg border border-mantu/30 bg-mantu/10 p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-mantu-light">Try this</div>
          <p className="mt-1 text-sm leading-snug text-white/90">{area.practice}</p>
        </div>
      )}
      {area.evidence.slice(0, 2).map((e) => (
        <EvidenceLine key={`${e.meeting}-${e.quote}`} evidence={e} label="You said" />
      ))}
    </motion.article>
  )
}

export function MomentCard({ moment }: { moment: MomentRow }) {
  return (
    <div className="rounded-lg border border-white/5 bg-black/20 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone="brand">{THEME_LABEL[moment.theme] ?? THEME_LABEL.other}</Pill>
        <span className="text-sm font-medium text-white/85">{moment.moment}</span>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          {moment.context && <EvidenceLine evidence={{ ...moment.evidence, quote: moment.context }} label="They said" />}
          <EvidenceLine evidence={moment.evidence} label="You said" />
          <p className="text-xs leading-relaxed text-white/55">{moment.whatHappened}</p>
        </div>
        <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">Could have said or done</div>
          <p className="mt-1 text-sm leading-snug text-white/90">{moment.betterAlternative}</p>
          {moment.why && <p className="mt-2 text-xs leading-relaxed text-white/50">Why: {moment.why}</p>}
        </div>
      </div>
    </div>
  )
}

export function MetricChips({ call }: { call: CallInsight }) {
  const m = call.metrics
  if (!m) return <span className="text-[11px] text-white/35">No metrics for this call.</span>
  const chip = (label: string, value: string, warn = false) => (
    <span key={label} className={`rounded-md px-2 py-1 text-[11px] tabular-nums ${warn ? 'bg-amber-400/10 text-amber-200' : 'bg-white/5 text-white/60'}`}>
      <span className="text-white/40">{label} </span>
      {value}
    </span>
  )
  return (
    <div className="flex flex-wrap gap-1.5">
      {chip('You spoke', pct(m.talk_ratio_you), (m.talk_ratio_you ?? 0) > COACHING_THRESHOLDS.talkRatioMax)}
      {chip('Questions', `${m.questions_you} (${m.open_questions_you} open)`)}
      {chip('Longest stretch', m.longest_monologue_you_seconds === null ? `${m.longest_monologue_you_words} words` : `${m.longest_monologue_you_seconds}s`)}
      {m.interruptions_by_you !== null && chip('Cut-ins', `${m.interruptions_by_you} by you · ${m.interruptions_of_you ?? 0} of you`)}
      {chip('Next step', m.next_step_dated ? 'agreed, dated' : m.next_step_agreed ? 'agreed, no date' : 'none', !m.next_step_agreed)}
    </div>
  )
}

export function CallCard({ call, moments, defaultOpen }: { call: CallInsight; moments: MomentRow[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen)
  return (
    <div className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-white/90">{call.title}</h3>
            <RunBadge call={call} />
            <Pill>{call.category === 'delivery' ? 'Delivery' : 'Sales'}{call.subtype ? ` · ${call.subtype.replace(/_/g, ' ')}` : ''}</Pill>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[11px] text-white/40">
            <span>{call.date}</span>
            {call.account && <span>{call.account}</span>}
            {call.dealBid && (
              <Link to={`/deals?bid=${call.dealBid}`} className="text-mantu-light hover:underline">
                Open deal →
              </Link>
            )}
            <MeetingLink evidence={{ meeting: call.file, date: '', title: 'Source meeting' }} />
          </div>
        </div>
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="rounded-md px-2 py-1 text-xs font-medium text-mantu-light transition-colors hover:bg-mantu/15"
        >
          {open ? 'Hide' : moments.length ? `Show ${moments.length} moment${moments.length === 1 ? '' : 's'}` : 'Show'}
        </button>
      </div>
      <div className="mt-3">
        <MetricChips call={call} />
      </div>
      {open && (
        <div className="mt-4 space-y-3">
          {moments.length === 0 ? (
            <EmptyNote>
              No coaching moment was recorded for this call. That means none was found with a quote of your own words, not that
              the call was perfect.
            </EmptyNote>
          ) : (
            moments.map((m) => <MomentCard key={`${m.evidence.meeting}-${m.evidence.quote}`} moment={m} />)
          )}
        </div>
      )}
    </div>
  )
}
