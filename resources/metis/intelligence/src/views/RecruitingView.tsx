import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { InterviewerCoaching, RecruitingCandidate, RecruitingModel } from '../../../src/shared/recruiting-model'
import { subtypeLabel, type CallTypeListResult } from '../../../src/shared/call-type-catalog'
import { CallTypeMenu } from '../components/CallTypeMenu'
import { EmptyState } from '../components/EmptyState'
import { useCallTypes, useRecruiting } from '../lib/callTypes'
import { coachingHints, evidenceSections, percent, QUALITY_LABEL, retentionNote, shortDate } from '../lib/recruiting'

const TITLE = 'Recruiting'
const STANDFIRST =
  'Candidates and roles from your interview calls. Kept apart from sales, job-relevant evidence only, each point with the words that support it.'

/**
 * Recruiting context (plan D4). A candidate list per role, a candidate page with evidence quotes, and coaching on the
 * user's own interviewing. There is no score and no ranking of candidates: the page shows evidence, the decision is
 * the interviewer's.
 */
export function RecruitingView() {
  const { model, unavailable, error } = useRecruiting()
  const { map, refresh } = useCallTypes()
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('candidate')

  const selected = useMemo(() => model?.candidates.find((c) => c.id === selectedId) ?? null, [model, selectedId])

  if (unavailable) {
    return (
      <EmptyState
        title={TITLE}
        standfirst={STANDFIRST}
        headline="Recruiting opens inside Métis."
        body="This view reads your interview calls from the app. Open Mantu Intelligence from Métis to see candidates and your interviewing."
      />
    )
  }
  if (!model) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-white/40" role="status">
        {error ?? 'Loading recruiting…'}
      </div>
    )
  }
  if (model.candidates.length === 0) {
    return (
      <EmptyState
        title={TITLE}
        standfirst={STANDFIRST}
        headline="No interviews yet."
        body={
          model.expired > 0
            ? `${model.expired} interview${model.expired === 1 ? ' is' : 's are'} past the retention period and no longer shown. New interviews appear here after Métis indexes them.`
            : 'Record an interview in Interview or Recruiting mode, or label a meeting as Recruiting in Meetings. It appears here after Métis indexes it.'
        }
      />
    )
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">{TITLE}</h1>
      <p className="mt-1 text-sm text-white/50">{STANDFIRST}</p>
      {error && (
        <p className="mt-3 text-xs text-amber-200" role="status">
          {error}
        </p>
      )}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[320px_1fr]">
        <CandidateList model={model} selectedId={selectedId} onSelect={(id) => setParams(id ? { candidate: id } : {})} />
        <div className="min-w-0 space-y-6">
          {selected ? (
            <CandidatePage candidate={selected} callTypes={map} onChanged={() => void refresh()} />
          ) : (
            <p className="rounded-xl border border-dashed border-white/15 p-6 text-sm text-white/45">
              Choose a candidate to see the evidence from their interviews.
            </p>
          )}
          <CoachingPanel coaching={model.coaching} />
        </div>
      </div>
    </div>
  )
}

function CandidateList({
  model,
  selectedId,
  onSelect
}: {
  model: RecruitingModel
  selectedId: string | null
  onSelect: (id: string | null) => void
}) {
  const byId = new Map(model.candidates.map((c) => [c.id, c]))
  return (
    <nav aria-label="Roles and candidates" className="space-y-4">
      {model.roles.map((role) => (
        <section key={role.id} aria-labelledby={`role-${role.id}`}>
          <h2 id={`role-${role.id}`} className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/40">
            {role.role} <span className="font-normal text-white/30">· {role.candidateIds.length}</span>
          </h2>
          <ul className="space-y-1">
            {role.candidateIds.map((id) => {
              const c = byId.get(id)
              if (!c) return null
              const active = id === selectedId
              return (
                <li key={id}>
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelect(active ? null : id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-mantu-light ${
                      active
                        ? 'border-mantu-light/60 bg-mantu/20 text-white'
                        : 'border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] text-white/80 hover:bg-white/5'
                    }`}
                  >
                    <span className="min-w-0 truncate">{c.name}</span>
                    <span className="flex-shrink-0 text-[11px] text-white/40">
                      {c.interviews.length} interview{c.interviews.length === 1 ? '' : 's'}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </nav>
  )
}

function CandidatePage({
  candidate: c,
  callTypes,
  onChanged
}: {
  candidate: RecruitingCandidate
  callTypes: CallTypeListResult
  onChanged: () => void
}) {
  const sections = evidenceSections(c)
  const note = retentionNote(c.retainUntil)
  return (
    <article aria-labelledby="candidate-name" className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
      <header>
        <h2 id="candidate-name" className="text-xl font-semibold text-white/95">
          {c.name}
        </h2>
        <p className="text-sm text-white/50">{c.role}</p>
        {note && <p className="mt-1 text-[11px] text-white/35">{note}</p>}
      </header>

      <section aria-labelledby="interviews-h" className="mt-4">
        <h3 id="interviews-h" className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/40">
          Interviews
        </h3>
        <ul className="space-y-1">
          {c.interviews.map((i) => (
            <li key={i.file} className="flex items-center gap-3 text-sm text-white/70">
              <span className="w-24 flex-shrink-0 text-xs text-white/40">{shortDate(i.date)}</span>
              <span className="min-w-0 flex-1 truncate">{i.stage ? subtypeLabel(i.stage) : 'Interview'}</span>
              {i.talkShare !== undefined && <span className="text-[11px] text-white/35">you spoke {percent(i.talkShare)}</span>}
              <CallTypeMenu
                file={i.file}
                item={callTypes[i.file] ?? { category: 'recruiting', ...(i.stage ? { subtype: i.stage } : {}), source: 'model' }}
                onChanged={onChanged}
              />
            </li>
          ))}
        </ul>
      </section>

      {sections.length === 0 ? (
        <p className="mt-5 text-sm text-white/40">No job-relevant evidence was kept from these interviews.</p>
      ) : (
        sections.map((s) => (
          <section key={s.kind} aria-labelledby={`ev-${s.kind}`} className="mt-5">
            <h3 id={`ev-${s.kind}`} className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/40">
              {s.label}
            </h3>
            <ul className="space-y-2.5">
              {s.items.map((e, idx) => (
                <li key={`${e.date}-${idx}`}>
                  <p className="text-sm text-white/85">
                    {e.statement}
                    {e.competency && <span className="ml-2 rounded-full bg-white/5 px-2 py-0.5 text-[10px] text-white/55">{e.competency}</span>}
                  </p>
                  {e.quote && (
                    <blockquote className="mt-0.5 border-l-2 border-mantu-light/50 pl-3 text-xs italic text-white/55">
                      “{e.quote}”<span className="not-italic text-white/30"> · {shortDate(e.date)}</span>
                    </blockquote>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {c.questions.length > 0 && (
        <section aria-labelledby="questions-h" className="mt-5">
          <h3 id="questions-h" className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/40">
            Questions asked and how they were answered
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-white/70">
              <thead className="text-white/40">
                <tr>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Question
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Topic
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Question
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Answer
                  </th>
                </tr>
              </thead>
              <tbody>
                {c.questions.map((q, idx) => (
                  <tr key={`${q.date}-${idx}`} className="border-t border-white/5 align-top">
                    <td className="py-1.5 pr-3 text-white/85">{q.question}</td>
                    <td className="py-1.5 pr-3">{q.topic || '—'}</td>
                    <td className="py-1.5 pr-3">{QUALITY_LABEL[q.quality]}</td>
                    <td className="py-1.5">{QUALITY_LABEL[q.answerQuality]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <p className="mt-5 text-[11px] text-white/30">Evidence only. Métis shows no score and no ranking of candidates.</p>
    </article>
  )
}

function CoachingPanel({ coaching }: { coaching: InterviewerCoaching }) {
  const hints = coachingHints(coaching)
  return (
    <section
      aria-labelledby="coach-h"
      className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5"
    >
      <h2 id="coach-h" className="text-lg font-semibold text-white/95">
        Your interviewing
      </h2>
      <p className="mt-0.5 text-xs text-white/45">
        About your own conduct as the interviewer, from {coaching.interviews} interview{coaching.interviews === 1 ? '' : 's'}.
      </p>
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Questions asked" value={String(coaching.questionsAsked)} />
        <Stat label="You spoke" value={percent(coaching.talkShareAvg) || '—'} hint="average share of words" />
        <Stat label="Topics per interview" value={String(coaching.topicsPerInterview)} />
        <Stat
          label="Strong questions"
          value={`${coaching.quality.strong} of ${coaching.quality.strong + coaching.quality.adequate + coaching.quality.weak}`}
        />
      </dl>
      {hints.length > 0 && (
        <ul className="mt-4 space-y-2">
          {hints.map((h, i) => (
            <li
              key={i}
              className={`rounded-lg border px-3 py-2 text-sm ${
                h.tone === 'good' ? 'border-emerald-400/30 bg-emerald-400/5 text-emerald-100' : 'border-amber-400/30 bg-amber-400/5 text-amber-100'
              }`}
            >
              <span className="sr-only">{h.tone === 'good' ? 'Going well: ' : 'To improve: '}</span>
              {h.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg bg-white/[0.03] px-3 py-2">
      <dt className="text-[11px] text-white/40">{label}</dt>
      <dd className="text-lg font-semibold text-white/90">{value}</dd>
      {hint && <div className="text-[10px] text-white/30">{hint}</div>}
    </div>
  )
}
