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
  interviewReducer,
  saveRequestOf,
  type InterviewUiState
} from '../lib/onboarding-interview'

const SAVE_DEBOUNCE_MS = 300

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
 * The role interview (G56): the four answers on one screen, then the next tour scene.
 * The team list is not part of onboarding. A completed interview still shows the assistants
 * it already created, so Replay does not create them again.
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

  const leftTeam = useRef(false)
  useEffect(() => {
    if (leftTeam.current || state.status !== 'in-progress' || state.step < INTERVIEW_PROPOSAL_STEP) return
    leftTeam.current = true
    onContinue(0)
  }, [onContinue, state.status, state.step])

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
        <QuestionStep
          state={state}
          onAnswer={(patch) => {
            dispatch({ type: 'record', patch })
            onContinue(0)
          }}
        />
      </div>
    )
  }

  return <div className="onboard-interview" />
}
