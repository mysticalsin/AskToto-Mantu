import { coachPathModel } from '@shared/coach-model'
import { COLD_CALL_COACHING_PROMPT } from '@shared/prompts'
import { type ModelTier, type ProviderId } from '@shared/providers'

export interface CoachAskModels {
  providerModels?: Partial<Record<string, string>>
  providerModelsThinking?: Partial<Record<string, string>>
  providerModelsDeep?: Partial<Record<string, string>>
}

/**
 * A cold-call coach ask uses the coach model, which never sends Opus.
 * Every other ask keeps the model the caller already resolved.
 */
export function coachAskModel(
  provider: ProviderId,
  _tier: ModelTier,
  resolved: string,
  prompt: string,
  models: CoachAskModels
): string {
  if (prompt.startsWith(COLD_CALL_COACHING_PROMPT)) {
    return coachPathModel(
      provider,
      models.providerModels ?? {},
      models.providerModelsThinking ?? {},
      models.providerModelsDeep ?? {}
    )
  }
  return resolved
}
