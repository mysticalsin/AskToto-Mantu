export type AskReadiness = 'ready' | 'dust' | 'connect' | 'unknown'

/** What the Ask box should say before an answer can be sent. Unknown keeps the ordinary invitation. */
export function askReadinessFromSettings(
  settings: { provider?: string; providerReady?: boolean; localFallbackReady?: boolean } | null | undefined
): AskReadiness {
  if (!settings) return 'unknown'
  if (settings.providerReady || settings.localFallbackReady) return 'ready'
  if (settings.provider === 'dust') return 'dust'
  return 'connect'
}

/** The deep-thinking control. The preference can still be set; the words say when it cannot change an answer yet. */
export function thinkingControlHint(on: boolean, readiness: AskReadiness = 'ready'): string {
  if (readiness === 'dust') return 'Deep thinking waits until you sign in to Dust'
  if (readiness === 'connect') return 'Deep thinking waits until an AI is connected'
  return on ? 'Deep thinking on: slower, more careful answers' : 'Deep thinking off: quicker answers'
}

export function askPlaceholder(input: {
  listening: boolean
  hasAnswer: boolean
  readiness?: AskReadiness
}): string {
  const readiness = input.readiness ?? 'ready'
  if (readiness === 'dust') {
    if (input.hasAnswer) return 'Sign in to Dust to ask a follow-up'
    return input.listening ? 'Sign in to Dust to ask about this meeting' : 'Sign in to Dust to ask about your screen'
  }
  if (readiness === 'connect') return 'Connect your AI in Settings to ask'
  if (input.listening) {
    return input.hasAnswer ? 'Ask a follow-up about the meeting…' : 'Ask anything about the meeting'
  }
  return input.hasAnswer ? 'Ask a follow-up…' : 'Ask anything about your screen'
}
