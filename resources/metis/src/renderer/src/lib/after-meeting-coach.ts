/**
 * After-meeting coach gate.
 *
 * Tony: the coach runs whenever a cloud coach is set up. Cold-call mode is not the switch, and there
 * is no separate coach setting. A cloud coach is a configured cloud or CLI provider whose coach path
 * is the base-tier model. That path never uses Opus: the interactive guardrail pins Claude to Haiku
 * or Sonnet, and any other provider whose base model is Opus-class does not count.
 * Local is not a cloud coach.
 */
import { CLI_PROVIDER_IDS } from '@shared/ask-routing'
import { PROVIDERS, applyInteractiveGuardrail, isDustReady, resolveModelTier, type ProviderId } from '@shared/providers'

/** Opus as its own model id. A word such as "purpose" is not Opus. */
const OPUS_MODEL = /(^|[^a-z0-9])opus([^a-z0-9]|$)/i

export interface CloudCoachSetup {
  provider?: string
  providerReady?: boolean
  hasKeys?: Partial<Record<string, boolean>>
  dustWorkspaceId?: string
  providerModels?: Partial<Record<string, string>>
  providerModelsThinking?: Partial<Record<string, string>>
  providerModelsDeep?: Partial<Record<string, string>>
  cliConnected?: Partial<Record<string, boolean>>
  /** null means no organisation allowlist. */
  allowedProviders?: readonly string[] | null
  /**
   * Accepted and ignored. Callers may still pass the live conversation mode; it must not change the answer.
   */
  mode?: string
}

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

function allowed(list: readonly string[] | null | undefined, id: string): boolean {
  if (list == null) return true
  return list.includes(id)
}

function pathCounts(id: ProviderId, setup: CloudCoachSetup): boolean {
  if (id === 'local') return false
  if (!allowed(setup.allowedProviders, id)) return false
  const decision = coachModelState(
    id,
    setup.providerModels ?? {},
    setup.providerModelsThinking ?? {},
    setup.providerModelsDeep ?? {}
  )
  return decision.state === 'ready' && !OPUS_MODEL.test(decision.model)
}

function isProviderId(id: string): id is ProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id)
}

/**
 * True when at least one cloud coach path is configured: Dust, a connected CLI, or the active
 * provider. Each path has to resolve to a non-empty base model that is not Opus.
 */
export function afterMeetingCoachEnabled(setup: CloudCoachSetup | null | undefined): boolean {
  if (!setup) return false
  const models = setup.providerModels ?? {}
  if (isDustReady(setup.hasKeys ?? {}, setup.dustWorkspaceId ?? '', models) && pathCounts('dust', setup)) {
    return true
  }
  const connected = setup.cliConnected ?? {}
  for (const id of CLI_PROVIDER_IDS) {
    if (connected[id] && pathCounts(id, setup)) return true
  }
  const provider = setup.provider ?? ''
  if (!setup.providerReady || !isProviderId(provider)) return false
  return pathCounts(provider, setup)
}
