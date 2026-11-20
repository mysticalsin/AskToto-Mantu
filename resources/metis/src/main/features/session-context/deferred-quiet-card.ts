/**
 * One automatic card held back by quiet mode.
 *
 * The ask is closed before the model runs, so nothing is shown while a call or a share is quiet. The question
 * main already filled is kept here and applied to the single replay when quiet ends, including after the live
 * session is gone. A newer deferral replaces the previous one: the release owes one card, not a backlog.
 */
export interface DeferredQuietCard {
  readonly prompt: string
  readonly transcript: string
}

let pending: DeferredQuietCard | null = null

export function rememberDeferredQuietCard(card: DeferredQuietCard): void {
  if (!card.transcript.trim() && !card.prompt.trim()) return
  pending = { prompt: card.prompt, transcript: card.transcript }
}

/** Takes the held card, if any. A second take is empty, so the replay cannot run twice. */
export function takeDeferredQuietCard(): DeferredQuietCard | null {
  const card = pending
  pending = null
  return card
}

export function clearDeferredQuietCard(): void {
  pending = null
}
