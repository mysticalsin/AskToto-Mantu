/**
 * Isolated vision ask for the Settings screen self-check. Never askStart, never overlay chat, never a teammate push.
 * Providers come from the company route (connected CLIs that read images, then the Operator-funded vision model).
 */
import type { AskStart, Settings } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { VISION_CHECK_PROMPT, VISION_CHECK_SYSTEM } from '@shared/screen-capture-check'
import type { createStream } from './llm'
import {
  backgroundStreamFields,
  backgroundUnavailableMessage,
  pickBackgroundCandidates,
  type BackgroundRouteDeps
} from './llm/background-route'
import { collectVisionStream } from './screen-capture-check'

export interface ScreenCheckAskDeps extends BackgroundRouteDeps {
  getSettings: () => Settings
  createStream: typeof createStream
  now?: () => number
}

export async function askVisionForScreenCheck(
  backend: 'local' | 'api',
  image: string,
  deps: ScreenCheckAskDeps
): Promise<{ text: string; label: string }> {
  if (backend === 'local') throw new Error('No on-device model is available.')
  const candidates = pickBackgroundCandidates(
    deps.getSettings(),
    { capability: 'askChat', tier: 'base', vision: true },
    deps
  )
  if (!candidates.length) throw new Error(backgroundUnavailableMessage())
  const req: AskStart = {
    id: `screen-check-${(deps.now ?? Date.now)()}`,
    mode: 'vision',
    prompt: VISION_CHECK_PROMPT,
    image,
    history: []
  }
  let lastError: Error | null = null
  for (const candidate of candidates) {
    try {
      const text = await collectVisionStream((handlers) =>
        deps.createStream({
          ...backgroundStreamFields(candidate),
          temperature: 0,
          idleMs: 45_000,
          maxOutputTokens: 80,
          freshConversation: true,
          system: VISION_CHECK_SYSTEM,
          req,
          handlers: {
            onDelta: handlers.onDelta,
            onDone: () => handlers.onDone(),
            onError: handlers.onError
          }
        })
      )
      return { text, label: PROVIDERS[candidate.provider].label }
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw lastError ?? new Error(backgroundUnavailableMessage())
}
