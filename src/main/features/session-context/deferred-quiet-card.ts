import { stepDeferral, initialDeferral, type DeferralState, type DeferredTrigger } from '@shared/intervention-deferral'
import type { QuietOutputChannel } from '@shared/quiet-mode-settings'

/**
 * The one deferred card main is holding. Transitions go through the shared table.
 * This module only stores the current state, scoped to the meeting that queued it.
 */

let machine: DeferralState = initialDeferral()
let heldSessionId: string | null = null
let heldOwnerId: string | null = null
/** Which card waits: the suggestion or the wrap-up. The replay must ask for the same one. */
let heldChannel: QuietOutputChannel = 'proactiveSuggestion'
/** The transcript session-end drops from the machine, kept for the one release ask. */
let oneShot: DeferredTrigger | null = null
/** The held meeting has ended, so the one replay has no live session handle. */
let endedSession = false
type SessionEndListener = (sessionId: string, channel: QuietOutputChannel) => void
let sessionListeners: SessionEndListener[] = []

function sameIdentity(reader?: { sessionId?: string | null; ownerId?: string | null }): boolean {
  const session = reader?.sessionId ?? null
  const owner = reader?.ownerId ?? null
  const sessionOk = session === heldSessionId || (endedSession && session === null)
  return sessionOk && owner === heldOwnerId
}

/** The meeting ended and its card is still waiting for the one replay. */
export function sessionEndReleased(): boolean {
  return endedSession && (machine.name === 'released' || machine.name === 'shown')
}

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
  channel?: QuietOutputChannel
  sessionId?: string
  ownerId?: string
}): void {
  if (!card.prompt.trim() && !card.transcript.trim()) return
  heldChannel = card.channel ?? 'proactiveSuggestion'
  heldSessionId = card.sessionId ?? null
  heldOwnerId = card.ownerId ?? null
  endedSession = false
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
export function consumeReleasedTrigger(reader?: {
  sessionId?: string | null
  ownerId?: string | null
}): DeferredTrigger | null {
  if (!sameIdentity(reader)) return null
  if (machine.name !== 'released' || machine.screenSharing) return null
  const trigger = oneShot ?? machine.trigger
  if (!trigger) return null
  oneShot = null
  machine = { ...machine, name: 'shown', trigger: null }
  heldSessionId = null
  heldOwnerId = null
  return trigger
}

export function readDeferralState(): DeferralState {
  return machine
}

export function clearDeferredQuietCard(): void {
  machine = initialDeferral()
  heldSessionId = null
  heldOwnerId = null
  endedSession = false
  oneShot = null
}

/** Fired when session end releases a card the quiet gate is still holding because a share is known. */
export function onDeferredSessionEnded(listener: SessionEndListener): () => void {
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
  endedSession = true
  if (machine.name === 'shown') {
    machine = stepDeferral(machine, { type: 'session-end' }).state
    oneShot = null
    heldSessionId = null
    heldOwnerId = null
    return
  }
  const owed =
    (machine.name === 'deferred' || machine.name === 'released') &&
    machine.trigger &&
    machine.trigger.kind !== 'objection'
      ? machine.trigger
      : null
  const blockedByShare = machine.screenSharing
  machine = stepDeferral(machine, { type: 'session-end' }).state
  oneShot = owed && machine.name === 'released' ? owed : null
  if (oneShot && blockedByShare) {
    for (const listener of [...sessionListeners]) listener(sessionId, heldChannel)
  }
}
