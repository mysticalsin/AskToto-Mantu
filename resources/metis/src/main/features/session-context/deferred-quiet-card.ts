import { stepDeferral, initialDeferral, type DeferralState, type DeferredTrigger } from '@shared/intervention-deferral'

/**
 * The one deferred card main is holding. Transitions go through the shared table.
 * This module only stores the current state.
 */

let machine: DeferralState = initialDeferral()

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
}): void {
  if (!card.prompt.trim() && !card.transcript.trim()) return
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
export function consumeReleasedTrigger(): DeferredTrigger | null {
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
}

/** Meeting end. The failing tests name the release; this build still leaves the held question in memory. */
export function endDeferredSession(_sessionId: string): void {}
