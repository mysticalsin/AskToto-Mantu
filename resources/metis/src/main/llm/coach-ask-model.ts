import { applyInteractiveGuardrail, type ModelTier, type ProviderId } from '@shared/providers'

/** Current ask-path model selection. Coach prompts still pass the guardrail result through. */
export function coachAskModel(
  provider: ProviderId,
  tier: ModelTier,
  resolved: string,
  _prompt: string,
  _models: {
    providerModels?: Partial<Record<string, string>>
    providerModelsThinking?: Partial<Record<string, string>>
    providerModelsDeep?: Partial<Record<string, string>>
  }
): string {
  return applyInteractiveGuardrail(provider, tier, resolved)
}
