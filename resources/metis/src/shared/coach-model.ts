import { PROVIDERS, applyInteractiveGuardrail, resolveModelTier, type ProviderId } from './providers'

/** Opus as its own model id. A word such as "purpose" is not Opus. */
export const OPUS_MODEL = /(^|[^a-z0-9])opus([^a-z0-9]|$)/i

export type CoachModelState = { state: 'ready'; model: string } | { state: 'opus-refused' } | { state: 'unconfigured' }

/**
 * Base tier, then the interactive guardrail. An Opus-class result never leaves this function:
 * the provider's fast model is used when that model is not Opus, otherwise the path is refused.
 */
export function coachModelState(
  id: ProviderId,
  providerModels: Partial<Record<string, string>> = {},
  thinkModels: Partial<Record<string, string>> = {},
  deepModels: Partial<Record<string, string>> = {}
): CoachModelState {
  const guarded = applyInteractiveGuardrail(
    id,
    'base',
    resolveModelTier(id, providerModels, thinkModels, 'base', deepModels)
  ).trim()
  if (!guarded) return { state: 'unconfigured' }
  if (!OPUS_MODEL.test(guarded)) return { state: 'ready', model: guarded }
  const fallback = (PROVIDERS[id].fastModel || '').trim()
  if (fallback && !OPUS_MODEL.test(fallback)) return { state: 'ready', model: fallback }
  return { state: 'opus-refused' }
}

/** The model a coach path would send, or empty when the path is unconfigured or Opus-refused. */
export function coachPathModel(
  id: ProviderId,
  providerModels: Partial<Record<string, string>> = {},
  thinkModels: Partial<Record<string, string>> = {},
  deepModels: Partial<Record<string, string>> = {}
): string {
  const decision = coachModelState(id, providerModels, thinkModels, deepModels)
  return decision.state === 'ready' ? decision.model : ''
}
