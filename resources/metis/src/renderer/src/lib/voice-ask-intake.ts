/**
 * A question spoken with hold-to-talk, arriving in the renderer (`voiceActions.onAsk`). Pure: App.tsx hands it the
 * bits of its own state.
 *
 * Main has already routed the text as a question and revealed the window without focus. This only decides whether to
 * ask: once per turn id (a repeated delivery asks nothing, even if the first was held back by a gate), never behind the
 * sign-in or onboarding gate, and never without a provider that can answer. It expands the bar, shows the answer view
 * and runs the ask marked `user-spoken-by-owner`, the provenance main attached to the turn.
 */
export interface VoiceAskIntakeDeps {
  /** Onboarding or the sign-in wall is showing. */
  blocked(): boolean
  /** A provider can answer (the same check a typed question makes). */
  providerReady(): boolean
  /** Open the bar from its minimized pill. */
  expand(): void
  showAnswer(): void
  /** Run the ask; returns the run id, or null when nothing started. */
  run(input: { prompt: string; inputOrigin: 'user-spoken-by-owner' }): string | null
  /** Record the turn so a follow-up keeps continuity. */
  remember(id: string, question: string): void
}

export function intakeVoiceAsk(
  seen: { current: string | null },
  ask: { turnId: string; text: string },
  deps: VoiceAskIntakeDeps
): boolean {
  if (seen.current === ask.turnId) return false
  seen.current = ask.turnId
  if (deps.blocked() || !deps.providerReady()) return false
  deps.expand()
  deps.showAnswer()
  const id = deps.run({ prompt: ask.text, inputOrigin: 'user-spoken-by-owner' })
  if (id) deps.remember(id, ask.text)
  return true
}

/**
 * Whether the renderer must hold a spoken question back: onboarding is not finished, or sign-in is required and not
 * satisfied. An auth status that has not arrived yet counts as not signed in.
 */
export function voiceAskBlocked(
  settings: { onboardingDone?: boolean } | null | undefined,
  auth: { configured?: boolean; enforced?: boolean; signedIn?: boolean } | null | undefined
): boolean {
  if (!settings?.onboardingDone) return true
  if (!auth) return true
  return !!(auth.configured || auth.enforced) && !auth.signedIn
}
