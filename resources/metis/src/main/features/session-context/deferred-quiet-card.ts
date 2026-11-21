import { stepDeferral, initialDeferral, type DeferralState, type DeferredTrigger } from '@shared/intervention-deferral'

/**
 * The one deferred card main is holding. Transitions go through the shared table.
 * This module only stores the current state, scoped to the meeting that queued it.
 */

let machine: DeferralState = initialDeferral()
let heldSessionId: string | null = null
/** The transcript session-end drops from the machine, kept for the one release ask. */
let oneShot: DeferredTrigger | null = null
let sessionListeners: Array<(sessionId: string) => void> = []

export function noteQuietSignals(signals: { quiet: boolean; screenSharing: boolean }): void {
  if (signals.quiet && oneShot) oneShot = null
  machine = stepDeferral(
    machine,
    signals.quiet
      ? { type: 'quiet-start', screenSharing: signals.screenSharing }
      : { type: 'quiet-end', screenSharing: signals.screenSharing }
  ).state
}

/** A quiet deferral queues the question and the trigger kind. A drop does not call this. */
export function queueDeferredTrigger(card: {
  prompt: string
  transcript: string
  kind?: DeferredTrigger['kind']
  sessionId?: string
  ownerId?: string
}): void {
  if (!card.prompt.trim() && !card.transcript.trim()) return
  if (card.sessionId) heldSessionId = card.sessionId
  oneShot = null
  machine = stepDeferral(machine, {
    type: 'trigger',
    trigger: { id: 'card', prompt: card.prompt, transcript: card.transcript, kind: card.kind ?? 'question' },
    budgetOk: true,
    quiet: true,
    screenSharing: machine.screenSharing
  }).state
}

/**
 * The replay may read the queued question only after quiet has ended and the screen is not shared.
 * That step moves the machine to shown, so a second read is empty.
 */
export function consumeReleasedTrigger(_reader?: {
  sessionId?: string | null
  ownerId?: string | null
}): DeferredTrigger | null {
  if (oneShot && machine.name === 'released' && !machine.screenSharing) {
    const trigger = oneShot
    oneShot = null
    machine = { ...machine, name: 'shown', trigger: null }
    heldSessionId = null
    return trigger
  }
  if (machine.name !== 'released' || machine.screenSharing || !machine.trigger) return null
  const trigger = machine.trigger
  machine = stepDeferral(machine, {
    type: 'trigger',
    trigger,
    budgetOk: true,
    quiet: false,
    screenSharing: false
  }).state
  return trigger
}

export function readDeferralState(): DeferralState {
  return machine
}

export function clearDeferredQuietCard(): void {
  machine = initialDeferral()
  heldSessionId = null
  oneShot = null
}

/** Fired when session end releases a card the quiet gate is still holding because a share is known. */
export function onDeferredSessionEnded(listener: (sessionId: string) => void): () => void {
  sessionListeners.push(listener)
  return () => {
    sessionListeners = sessionListeners.filter((item) => item !== listener)
  }
}

/**
 * A call ending releases a deferred question whatever the share state, then forgets it.
 * A later quiet-end cannot replay that transcript. Another session's card is left alone.
 */
export function endDeferredSession(sessionId: string): void {
  if (heldSessionId && heldSessionId !== sessionId) return
  const owed =
    machine.trigger &&
    machine.trigger.kind !== 'objection' &&
    machine.name !== 'idle' &&
    machine.name !== 'dropped-by-budget'
      ? machine.trigger
      : null
  const blockedByShare = machine.screenSharing
  machine = stepDeferral(machine, { type: 'session-end' }).state
  oneShot = owed && machine.name === 'released' ? owed : null
  heldSessionId = null
  if (oneShot && blockedByShare) {
    for (const listener of [...sessionListeners]) listener(sessionId)
  }
}
