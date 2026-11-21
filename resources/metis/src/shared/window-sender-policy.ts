/**
 * Per-window verdict for a read IPC channel.
 * The red stub throws so the pair tests fail before the allowlist exists.
 */
export type SenderWindow = 'main' | 'onboarding' | 'coach-pin' | 'app' | 'unknown'

export type SenderVerdict = 'allow' | 'refuse'

export function decideChannelSender(_window: SenderWindow, _channel: string): SenderVerdict {
  throw new Error('not implemented')
}

export function rendererWindowFromSearch(search: string): 'main' | 'onboarding' | 'coach-pin' {
  const params = new URLSearchParams(search)
  if (params.get('surface') === 'coach') return 'coach-pin'
  if (params.get('exclusiveOnboarding') === '1') return 'onboarding'
  return 'main'
}

export function currentRendererSearch(): string {
  const loc = (globalThis as { location?: { search?: string } }).location
  return typeof loc?.search === 'string' ? loc.search : ''
}

export function rendererMayInvoke(channel: string, search = currentRendererSearch()): boolean {
  return decideChannelSender(rendererWindowFromSearch(search), channel) === 'allow'
}
