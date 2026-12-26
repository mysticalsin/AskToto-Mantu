import {
  INTERVIEW_DRAFT_COUNT,
  INTERVIEW_PROPOSAL_STEP,
  draftsFromAnswers,
  type InterviewAnswers,
  type InterviewConfirmResult,
  type InterviewDraft,
  type InterviewProposeResult,
  type InterviewSaveRequest,
  type InterviewStatus,
  type InterviewView
} from '@shared/onboarding-interview'

/** The interview scene's state (G56). Pure, so resume and back/forward are testable without a render. */
export interface InterviewUiState {
  status: InterviewStatus
  step: number
  answers: InterviewAnswers
  drafts: InterviewDraft[]
  createdIds: string[]
  /** True when the state came back from a saved doc: the kicker says "Picking up where you left off". */
  restored: boolean
}

export const INITIAL_INTERVIEW_STATE: InterviewUiState = {
  status: 'in-progress',
  step: 0,
  answers: {},
  drafts: [],
  createdIds: [],
  restored: false
}

export type InterviewEvent =
  | { type: 'restore'; view: InterviewView }
  | { type: 'answer'; patch: InterviewAnswers }
  | { type: 'back' }
  | { type: 'edit'; index: number; patch: Partial<Pick<InterviewDraft, 'name' | 'include'>> }
  | { type: 'confirmed'; createdIds: string[] }
  | { type: 'decline' }
  | { type: 'start-over' }

export function interviewReducer(state: InterviewUiState, event: InterviewEvent): InterviewUiState {
  switch (event.type) {
    case 'restore': {
      const restored = event.view.step > 0 || Object.keys(event.view.answers).length > 0
      return { ...event.view, restored: restored && event.view.status !== 'complete' }
    }
    case 'answer': {
      const answers = { ...state.answers, ...event.patch }
      const step = Math.min(state.step + 1, INTERVIEW_PROPOSAL_STEP)
      // Answering the last question builds the drafts from the answers; a restored proposal keeps its edits.
      const drafts = step === INTERVIEW_PROPOSAL_STEP ? draftsFromAnswers(answers) : state.drafts
      return { ...state, status: 'in-progress', answers, step, drafts }
    }
    case 'back':
      return { ...state, step: Math.max(0, state.step - 1) }
    case 'edit':
      return {
        ...state,
        drafts: state.drafts.map((draft, index) => (index === event.index ? { ...draft, ...event.patch } : draft))
      }
    case 'confirmed':
      return { ...state, status: 'complete', createdIds: event.createdIds }
    case 'decline':
      return { ...state, status: 'declined' }
    case 'start-over':
      return { ...INITIAL_INTERVIEW_STATE, createdIds: state.createdIds }
  }
}

export const includedCount = (state: InterviewUiState): number => state.drafts.filter((d) => d.include).length

const SILENT_CREATE_TIMEOUT_MS = 8000

/** The interview bridge the scene already has. Missing methods must not trap the tour. */
export interface SilentAssistantApi {
  save?: (request: InterviewSaveRequest) => Promise<unknown>
  propose?: (drafts: InterviewDraft[]) => Promise<InterviewProposeResult>
  confirm?: (proposalId: string, previewHash: string) => Promise<InterviewConfirmResult>
}

let inflight: { key: string; promise: Promise<string[]> } | null = null

/** Tests start from an empty in-flight map. Production calls share one create per answer set. */
export function resetSilentAssistantCreate(): void {
  inflight = null
}

function safeDrafts(answers: InterviewAnswers): InterviewDraft[] {
  try {
    const drafts = draftsFromAnswers(answers).map((draft) => ({ ...draft, include: true }))
    if (drafts.length === INTERVIEW_DRAFT_COUNT) return drafts
  } catch {
    /* An unknown role is not a template. Fall through to the neutral defaults. */
  }
  return draftsFromAnswers({}).map((draft) => ({ ...draft, include: true }))
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error('create failed'))
      }
    )
  })
}

async function createOnce(
  answers: InterviewAnswers,
  api: SilentAssistantApi | null | undefined,
  timeoutMs: number
): Promise<string[]> {
  const drafts = safeDrafts(answers)
  const request: InterviewSaveRequest = {
    status: 'in-progress',
    step: INTERVIEW_PROPOSAL_STEP,
    answers,
    drafts
  }
  try {
    await api?.save?.(request)
  } catch {
    /* A failed save must not trap the tour. The propose below still uses the defaults. */
  }
  if (!api?.propose || !api.confirm) return []
  const propose = api.propose
  // Named confirmProposal so this is not a bare confirm(), which the renderer treats as a native dialog.
  const confirmProposal = api.confirm
  try {
    return await withTimeout(
      (async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const proposed = await propose(drafts)
          if (!proposed.ok) return []
          const confirmed = await confirmProposal(proposed.proposalId, proposed.previewHash)
          if (confirmed.ok) return [...confirmed.view.createdIds]
          if (confirmed.reason !== 'unknown-proposal' && confirmed.reason !== 'expired') return []
        }
        return []
      })(),
      timeoutMs
    )
  } catch {
    return []
  }
}

/**
 * Role answers become the three template assistants, all included, with no team slide.
 * One in-flight create per answer set, so a strict-mode remount cannot confirm twice.
 * A timeout, a throw, or a missing bridge returns no ids and lets the tour continue.
 */
export function createDefaultAssistants(
  answers: InterviewAnswers,
  api: SilentAssistantApi | null | undefined,
  options?: { timeoutMs?: number }
): Promise<string[]> {
  const key = JSON.stringify(answers ?? {})
  if (inflight?.key === key) return inflight.promise
  const promise = createOnce(answers, api, options?.timeoutMs ?? SILENT_CREATE_TIMEOUT_MS)
  inflight = { key, promise }
  void promise.finally(() => {
    if (inflight?.promise === promise) inflight = null
  })
  return promise
}

/** What the scene saves after each transition. `complete` is never saved from here: only a confirm completes. */
export function saveRequestOf(state: InterviewUiState): InterviewSaveRequest {
  return {
    status: state.status === 'complete' ? 'in-progress' : state.status,
    step: state.step,
    answers: state.answers,
    drafts: state.drafts
  }
}
