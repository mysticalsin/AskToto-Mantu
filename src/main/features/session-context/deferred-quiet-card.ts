import { stepDeferral, initialDeferral, type DeferralState, type DeferredTrigger } from '@shared/intervention-deferral'

/**
 * The one deferred card main is holding. Transitions go through the shared table.
 * This module only stores the current state, scoped to the meeting that queued it.
 */

let machine: DeferralState = initialDeferral()
let heldSessionId: string | null = null
let heldOwnerId: string | null = null

function sameIdentity(reader?: { sessionId?: string | null; ownerId?: string | null }): boolean {
  return (reader?.sessionId ?? null) === heldSessionId && (reader?.ownerId ?? null) === heldOwnerId
}

export function noteQuietSignals(signals: { quiet: boolean; screenSharing: boolean }): void {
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
  heldSessionId = card.sessionId ?? null
  heldOwnerId = card.ownerId ?? null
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
  const trigger = machine.trigger
  if (!trigger) return null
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
}

/** A call that ends takes its held card and the transcript in it along. Another session's card is left alone. */
export function endDeferredSession(sessionId: string): void {
  if (heldSessionId && heldSessionId !== sessionId) return
  machine = stepDeferral(machine, { type: 'session-end' }).state
  heldSessionId = null
  heldOwnerId = null
}
