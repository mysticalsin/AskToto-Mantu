import { PROVIDERS } from './providers'

/** Catalog ids. Coach and the top bar use only these two. */
export const INTERACTIVE_HAIKU = 'claude-haiku-4-5-20251001'
export const INTERACTIVE_SONNET = 'claude-sonnet-4-6'

export type InteractiveSurfaceModel =
  | { ok: true; model: typeof INTERACTIVE_HAIKU | typeof INTERACTIVE_SONNET }
  | { ok: false; error: string }

/**
 * One preference, one id. Off is Haiku. On is Sonnet.
 * A missing id is an error. This function never picks Opus or a larger model.
 */
export function interactiveSurfaceModel(
  extraHardThinking: boolean,
  catalog: readonly string[] = PROVIDERS.anthropic.models
): InteractiveSurfaceModel {
  const model = extraHardThinking === true ? INTERACTIVE_SONNET : INTERACTIVE_HAIKU
  if (!catalog.includes(model)) {
    const name = model === INTERACTIVE_SONNET ? 'Claude Sonnet' : 'Claude Haiku'
    return { ok: false, error: `${name} is not available. Nothing was sent.` }
  }
  return { ok: true, model }
}
