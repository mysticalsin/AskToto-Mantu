/**
 * Isolated vision ask for the Settings screen self-check.
 * Stub: nothing calls it yet, so today's behaviour is unchanged.
 */
import type { Settings } from '@shared/ipc'
import type { createStream } from './llm'
import type { BackgroundRouteDeps } from './llm/background-route'

export interface ScreenCheckAskDeps extends BackgroundRouteDeps {
  getSettings: () => Settings
  createStream: typeof createStream
  now?: () => number
}

export async function askVisionForScreenCheck(
  _backend: 'local' | 'api',
  _image: string,
  _deps: ScreenCheckAskDeps
): Promise<{ text: string; label: string }> {
  return { text: '', label: '' }
}
