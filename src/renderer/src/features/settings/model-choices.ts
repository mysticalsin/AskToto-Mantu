import { PROVIDERS, type ProviderId } from '@shared/providers'

/** Merge curated models first, then any live-discovered models and the user's current choice. */
export function modelOptions(id: ProviderId, current: string, discovered?: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (model: string): void => {
    if (!model || seen.has(model)) return
    seen.add(model)
    out.push(model)
  }
  if (current) add(current)
  for (const model of PROVIDERS[id].models) add(model)
  if (discovered) {
    for (const model of discovered) add(model)
  }
  return out
}

/** Anthropic's models are a cost guardrail, not a choice. Empty model lists have nothing to pick. */
export function choosesModel(id: ProviderId, discovered?: readonly string[]): boolean {
  return id !== 'anthropic' && (PROVIDERS[id].models.length > 0 || (discovered?.length ?? 0) > 0)
}
