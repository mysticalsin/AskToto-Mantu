import type { TriggerKind } from './turn-triggers'

/**
 * Lifecycle of one automatic card held for quiet mode.
 *
 * The table is the whole policy. Callers translate signals into events. A card that has been deferred
 * stays queued across listening-stop, and it cannot enter `shown` while the screen is shared.
 */

export const DEFERRAL_STATES = ['idle', 'deferred', 'released', 'shown', 'dropped-by-budget'] as const
export type DeferralStateName = (typeof DEFERRAL_STATES)[number]

export interface DeferredTrigger {
  readonly id: string
  readonly prompt: string
  readonly transcript: string
  /** Absent only for a card queued before kinds were carried. Answer cards require `question`. */
  readonly kind?: TriggerKind
}

export interface DeferralState {
  readonly name: DeferralStateName
  readonly screenSharing: boolean
  readonly quiet: boolean
  readonly listening: boolean
  readonly trigger: DeferredTrigger | null
}

export type DeferralEvent =
  | { readonly type: 'quiet-start'; readonly screenSharing: boolean }
  | { readonly type: 'quiet-end'; readonly screenSharing: boolean }
  | { readonly type: 'listening-stop' }
  | {
      readonly type: 'trigger'
      readonly trigger: DeferredTrigger
      readonly budgetOk: boolean
      readonly quiet: boolean
      readonly screenSharing: boolean
    }
  | { readonly type: 'budget-exhausted' }
  | { readonly type: 'session-end' }

/** `run` is the only admit that may put a card on screen, and only when the screen is not shared. */
export type DeferralAdmit = 'run' | 'defer' | 'drop'

export interface DeferralStep {
  readonly state: DeferralState
  readonly admit: DeferralAdmit
}

export function initialDeferral(): DeferralState {
  return { name: 'idle', screenSharing: false, quiet: false, listening: true, trigger: null }
}

/** The answer-card path is questions only. Any other carried kind stays out of it. */
function isAnswerQuestion(trigger: DeferredTrigger | null): boolean {
  return trigger?.kind === 'question'
}

function admitOf(state: DeferralState): DeferralAdmit {
  if (state.screenSharing) return state.name === 'dropped-by-budget' ? 'drop' : 'defer'
  if (state.name === 'released' || state.name === 'shown') return 'run'
  if (state.name === 'dropped-by-budget') return 'drop'
  return 'defer'
}

function stopListening(state: DeferralState): DeferralState {
  return { ...state, listening: false }
}

function refuseBudget(state: DeferralState): DeferralState {
  if (state.name === 'deferred' || state.name === 'released') return state
  return { ...state, name: 'dropped-by-budget', trigger: null }
}

function onQuietStart(state: DeferralState, event: { readonly screenSharing: boolean }): DeferralState {
  const held = state.name === 'released' || state.name === 'shown' ? 'deferred' : state.name
  return { ...state, name: held, quiet: true, screenSharing: event.screenSharing }
}

/** A meeting ending releases a still-deferred question even while a share is known, then forgets the transcript.
 *  A card already shown is not released again. */
function onSessionEnd(state: DeferralState): DeferralState {
  if (state.name === 'shown') return { ...initialDeferral(), listening: state.listening }
  if (isAnswerQuestion(state.trigger) && state.name !== 'idle' && state.name !== 'dropped-by-budget') {
    return { ...state, name: 'released', quiet: false, screenSharing: false, trigger: null }
  }
  return { ...initialDeferral(), listening: state.listening }
}

function onQuietEnd(state: DeferralState, event: { readonly screenSharing: boolean }): DeferralState {
  if (event.screenSharing) {
    const held = state.name === 'released' || state.name === 'shown' ? 'deferred' : state.name
    return { ...state, name: held, quiet: true, screenSharing: true }
  }
  const release = state.name === 'deferred' && isAnswerQuestion(state.trigger)
  return {
    ...state,
    name: release ? 'released' : state.name,
    quiet: false,
    screenSharing: false
  }
}

function onTrigger(state: DeferralState, event: Extract<DeferralEvent, { type: 'trigger' }>): DeferralState {
  if (!event.budgetOk) {
    if (state.name === 'deferred' || state.name === 'released') return state
    return {
      ...state,
      name: 'dropped-by-budget',
      screenSharing: event.screenSharing,
      quiet: event.quiet,
      trigger: null
    }
  }
  if (event.screenSharing || event.quiet) {
    return {
      ...state,
      name: 'deferred',
      screenSharing: event.screenSharing,
      quiet: true,
      trigger: event.trigger
    }
  }
  const trigger = state.name === 'released' && state.trigger ? state.trigger : event.trigger
  if (!isAnswerQuestion(trigger)) {
    return { ...state, name: 'deferred', screenSharing: false, quiet: false, trigger }
  }
  return { ...state, name: 'shown', screenSharing: false, quiet: false, trigger }
}

type Table = {
  [Name in DeferralStateName]: {
    [Type in DeferralEvent['type']]: (
      state: DeferralState,
      event: Extract<DeferralEvent, { type: Type }>
    ) => DeferralState
  }
}

/** Every state has a row, and every event has a cell. Guards live in the cells, not in the callers. */
const TABLE: Table = {
  idle: {
    'quiet-start': onQuietStart,
    'quiet-end': onQuietEnd,
    'listening-stop': stopListening,
    trigger: onTrigger,
    'budget-exhausted': refuseBudget,
    'session-end': onSessionEnd
  },
  deferred: {
    'quiet-start': onQuietStart,
    'quiet-end': onQuietEnd,
    'listening-stop': stopListening,
    trigger: onTrigger,
    'budget-exhausted': refuseBudget,
    'session-end': onSessionEnd
  },
  released: {
    'quiet-start': onQuietStart,
    'quiet-end': onQuietEnd,
    'listening-stop': stopListening,
    trigger: onTrigger,
    'budget-exhausted': refuseBudget,
    'session-end': onSessionEnd
  },
  shown: {
    'quiet-start': onQuietStart,
    'quiet-end': onQuietEnd,
    'listening-stop': stopListening,
    trigger: onTrigger,
    'budget-exhausted': refuseBudget,
    'session-end': onSessionEnd
  },
  'dropped-by-budget': {
    'quiet-start': onQuietStart,
    'quiet-end': onQuietEnd,
    'listening-stop': stopListening,
    trigger: onTrigger,
    'budget-exhausted': refuseBudget,
    'session-end': onSessionEnd
  }
}

export function stepDeferral(state: DeferralState, event: DeferralEvent): DeferralStep {
  const next = apply(state, event)
  return { state: next, admit: admitOf(next) }
}

function apply(state: DeferralState, event: DeferralEvent): DeferralState {
  switch (event.type) {
    case 'quiet-start':
      return TABLE[state.name]['quiet-start'](state, event)
    case 'quiet-end':
      return TABLE[state.name]['quiet-end'](state, event)
    case 'listening-stop':
      return TABLE[state.name]['listening-stop'](state, event)
    case 'trigger':
      return TABLE[state.name].trigger(state, event)
    case 'budget-exhausted':
      return TABLE[state.name]['budget-exhausted'](state, event)
    case 'session-end':
      return TABLE[state.name]['session-end'](state, event)
  }
}

/**
 * Whether a card that was deferred is owed now. Listening stopping does not clear it.
 * A share still in progress does not release it.
 */
export function deferralOwed(args: {
  listening: boolean
  screenSharing: boolean
  deferred: boolean
  kind?: TriggerKind
}): boolean {
  if (!args.deferred) return false
  let state = stepDeferral(initialDeferral(), {
    type: 'trigger',
    trigger: { id: 'owed', prompt: '', transcript: 'held', kind: args.kind ?? 'question' },
    budgetOk: true,
    quiet: true,
    screenSharing: args.screenSharing
  }).state
  if (!args.listening) state = stepDeferral(state, { type: 'listening-stop' }).state
  state = stepDeferral(state, { type: 'quiet-end', screenSharing: args.screenSharing }).state
  return (state.name === 'released' || state.name === 'shown') && !state.screenSharing
}
