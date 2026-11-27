import { useEffect, useReducer, useRef, useState } from 'react'
import {
  INTERVIEW_PROPOSAL_STEP,
  INTERVIEW_QUESTIONS,
  INTERVIEW_ROLE_OTHER_MAX_CHARS,
  type InterviewAnswers,
  type InterviewView
} from '@shared/onboarding-interview'
import {
  INITIAL_INTERVIEW_STATE,
  includedCount,
  interviewReducer,
  saveRequestOf,
  type InterviewUiState
} from '../lib/onboarding-interview'

const SAVE_DEBOUNCE_MS = 300
export const INTERVIEW_CREATE_ERROR = 'Métis couldn’t create these. Try again.'

/**
 * Whether the role interview can run: main answers `ok` only when signed in with a memory partition open. The
 * saved doc it returns is what the scene resumes from after a quit (G56, R005).
 */
export function useInterviewAvailability(): { available: boolean; view: InterviewView | null } {
  const [view, setView] = useState<InterviewView | null>(null)
  useEffect(() => {
    let live = true
    void window.toto.onboardingInterview
      ?.load()
      .then((result) => {
        if (live && result.ok) setView(result.view)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  return { available: view !== null, view }
}

function questionsAnswered(draft: InterviewAnswers): boolean {
  return (
    draft.role !== undefined &&
    (draft.role !== 'other' || (draft.roleOther ?? '').trim().length > 0) &&
    (draft.meetings?.length ?? 0) > 0 &&
    draft.outcome !== undefined &&
    draft.tone !== undefined
  )
}

/** All four answers on one screen. Continue builds the team; nothing is asked again. */
function QuestionStep({
  state,
  onAnswer
}: {
  state: InterviewUiState
  onAnswer: (patch: InterviewAnswers) => void
}): JSX.Element {
  const [draft, setDraft] = useState<InterviewAnswers>(state.answers)
  const ready = questionsAnswered(draft)
  const selected = (key: (typeof INTERVIEW_QUESTIONS)[number]['key'], id: string): boolean => {
    const value = draft[key]
    return Array.isArray(value) ? (value as string[]).includes(id) : value === id
  }
  const pick = (question: (typeof INTERVIEW_QUESTIONS)[number], id: string): void => {
    if (question.key === 'meetings') {
      const current = draft.meetings ?? []
      const next = current.includes(id as never)
        ? current.filter((m) => m !== id)
        : [...current, id as (typeof current)[number]].slice(-question.max)
      setDraft({ ...draft, meetings: next.length > 0 ? next : undefined })
      return
    }
    setDraft({ ...draft, [question.key]: id })
  }
  return (
    <div className="scene-enter onboard-interview-step flex flex-col items-center gap-4">
      <h2 className="onboard-act4-title m-0">What do you do?</h2>
      {INTERVIEW_QUESTIONS.map((question) => (
        <div key={question.key} className="flex flex-col items-center gap-2">
          {question.key !== 'role' && <p className="onboard-act4-kicker m-0">{question.title}</p>}
          <div className="onboard-interview-chips" role="group" aria-label={question.title}>
            {question.choices.map((choice) => (
              <button
                key={choice.id}
                type="button"
                aria-pressed={selected(question.key, choice.id)}
                onClick={() => pick(question, choice.id)}
                className={
                  'onboard-interview-chip no-drag focus-ring' + (selected(question.key, choice.id) ? ' is-selected' : '')
                }
              >
                {choice.label}
              </button>
            ))}
          </div>
          {question.key === 'role' && draft.role === 'other' && (
            <input
              type="text"
              aria-label="Your work"
              placeholder="Your work, in a few words"
              maxLength={INTERVIEW_ROLE_OTHER_MAX_CHARS}
              value={draft.roleOther ?? ''}
              onChange={(e) => setDraft({ ...draft, roleOther: e.target.value })}
              className="onboard-interview-input no-drag focus-ring"
            />
          )}
        </div>
      ))}
      <button
        type="button"
        disabled={!ready}
        onClick={() => onAnswer(draft)}
        className={'onboard-cta no-drag focus-ring' + (ready ? '' : ' onboard-cta--muted')}
      >
        Continue
      </button>
    </div>
  )
}

/**
 * The role interview (G56): the four answers on one screen, then a short team list. Assistants are created
 * only through the G48 propose, exact preview, confirm path. Every transition is saved
 * (debounced, flushed on unmount) so a quit resumes at the same question. A completed interview shows its
 * assistants instead of the questions, so Replay never creates them again.
 */
export function OnboardingInterviewScene({
  initial,
  onContinue
}: {
  initial: InterviewView
  onContinue: (createdCount: number) => void
}): JSX.Element {
  const [state, dispatch] = useReducer(interviewReducer, INITIAL_INTERVIEW_STATE, (s) =>
    interviewReducer(s, { type: 'restore', view: initial })
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [names, setNames] = useState<string[]>([])
  const pendingRef = useRef<{ timer: ReturnType<typeof setTimeout>; flush: () => void } | null>(null)
  const firstRef = useRef(true)

  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false
      return
    }
    if (state.status === 'complete') {
      pendingRef.current = null
      return
    }
    const request = saveRequestOf(state)
    const flush = (): void => void window.toto.onboardingInterview?.save(request).catch(() => undefined)
    const timer = setTimeout(() => {
      pendingRef.current = null
      flush()
    }, SAVE_DEBOUNCE_MS)
    pendingRef.current = { timer, flush }
    return () => clearTimeout(timer)
  }, [state])
  // Unmount (Continue, Skip, quit) flushes the last transition instead of dropping it.
  useEffect(
    () => () => {
      const pending = pendingRef.current
      if (pending) {
        clearTimeout(pending.timer)
        pending.flush()
      }
    },
    []
  )

  useEffect(() => {
    if (state.status !== 'complete' || state.createdIds.length === 0) return
    let live = true
    void window.toto.assistants
      ?.list()
      .then((result) => {
        if (!live || !result.ok) return
        const ids = new Set(state.createdIds)
        setNames(result.assistants.filter((a) => ids.has(a.assistantId)).map((a) => a.name))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [state.status, state.createdIds])

  const create = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const api = window.toto.onboardingInterview
      // A proposal lives ten minutes in main and is gone after a restart: re-propose once on those refusals.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const proposed = await api.propose(state.drafts)
        if (!proposed.ok) break
        const confirmed = await api.confirm(proposed.proposalId, proposed.previewHash)
        if (confirmed.ok) {
          dispatch({ type: 'confirmed', createdIds: confirmed.view.createdIds })
          onContinue(confirmed.view.createdIds.length)
          return
        }
        if (confirmed.reason !== 'unknown-proposal' && confirmed.reason !== 'expired') break
      }
      setError(INTERVIEW_CREATE_ERROR)
    } catch {
      setError(INTERVIEW_CREATE_ERROR)
    } finally {
      setBusy(false)
    }
  }

  if (state.status === 'complete') {
    return (
      <div key="interview-summary" className="scene-enter onboard-interview flex flex-col items-center gap-5">
        <div className="onboard-act4-heading flex flex-col items-center gap-2">
          <p className="onboard-act4-kicker">Already set up</p>
          <h2 className="onboard-act4-title">Your assistants</h2>
          {names.length > 0 && <p className="onboard-act4-lead">{names.join(', ')}</p>}
        </div>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => dispatch({ type: 'start-over' })}
            className="onboard-interview-text no-drag focus-ring"
          >
            Start over
          </button>
          <button type="button" onClick={() => onContinue(0)} className="onboard-cta no-drag focus-ring">
            Continue
          </button>
        </div>
      </div>
    )
  }

  if (state.step < INTERVIEW_PROPOSAL_STEP) {
    return (
      <div className="onboard-interview flex flex-col items-center">
        <QuestionStep state={state} onAnswer={(patch) => dispatch({ type: 'finish-questions', patch })} />
      </div>
    )
  }

  const count = includedCount(state)
  return (
    <div key="interview-team" className="scene-enter onboard-interview flex flex-col items-center gap-5">
      <h2 className="onboard-act4-title m-0">Your team</h2>
      <div className="flex w-full max-w-[420px] flex-col gap-2">
        {state.drafts.map((draft, index) => (
          <div key={index} className="flex items-center gap-3">
            <input
              type="text"
              aria-label={`Assistant ${index + 1} name`}
              value={draft.name}
              maxLength={60}
              onChange={(e) => dispatch({ type: 'edit', index, patch: { name: e.target.value } })}
              className="onboard-interview-name no-drag focus-ring min-w-0 flex-1"
            />
            <label className="onboard-interview-include no-drag">
              <input
                type="checkbox"
                checked={draft.include}
                onChange={(e) => dispatch({ type: 'edit', index, patch: { include: e.target.checked } })}
              />
              Include
            </label>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="onboard-interview-error">
          {error}
        </p>
      )}
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => dispatch({ type: 'back' })}
          className="onboard-interview-text no-drag focus-ring"
        >
          Back
        </button>
        <button
          type="button"
          onClick={() => {
            // Saved directly: the scene unmounts in the same render, before the debounced save could run.
            if (pendingRef.current) clearTimeout(pendingRef.current.timer)
            pendingRef.current = null
            const declined = interviewReducer(state, { type: 'decline' })
            void window.toto.onboardingInterview?.save(saveRequestOf(declined)).catch(() => undefined)
            dispatch({ type: 'decline' })
            onContinue(0)
          }}
          className="onboard-interview-text no-drag focus-ring"
        >
          Not now
        </button>
        <button
          type="button"
          disabled={count === 0 || busy || state.drafts.some((d) => d.include && d.name.trim() === '')}
          onClick={() => void create()}
          className={'onboard-cta no-drag focus-ring' + (count === 0 || busy ? ' onboard-cta--muted' : '')}
        >
          {busy ? 'Creating…' : 'Create'}
        </button>
      </div>
    </div>
  )
}
