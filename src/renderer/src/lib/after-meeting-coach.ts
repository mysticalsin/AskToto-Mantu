/**
 * After-meeting coach gate.
 *
 * Tony: the coach runs whenever a cloud coach is set up. Cold-call mode is not the switch, and there
 * is no separate coach setting. A cloud coach is a configured cloud or CLI provider whose coach path
 * is the base-tier model. By default that is never Opus. A model a person picked wins, so on Claude and the
 * CLIs a picked Opus keeps the coach; elsewhere a provider whose base model is Opus-class does not count.
 * Local is not a cloud coach.
 */
import { CLI_PROVIDER_IDS } from '@shared/ask-routing'
import { PROVIDERS, applyInteractiveGuardrail, isDustReady, resolveModelTier, type ProviderId } from '@shared/providers'

/** Opus as its own model id. A word such as "purpose" is not Opus. */
const OPUS_MODEL = /(^|[^a-z0-9])opus([^a-z0-9]|$)/i

/** Providers whose coach was on whatever model was picked; hiding it for a picked Opus would remove it. */
const ANY_PICK_COUNTS: readonly ProviderId[] = ['anthropic', ...CLI_PROVIDER_IDS]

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

/** The model a coach path would send for this provider: base tier, then the interactive guardrail. */
export function coachPathModel(
  id: ProviderId,
  providerModels: Partial<Record<string, string>> = {},
  thinkModels: Partial<Record<string, string>> = {},
  deepModels: Partial<Record<string, string>> = {}
): string {
  const raw = resolveModelTier(id, providerModels, thinkModels, 'base', deepModels)
  return applyInteractiveGuardrail(id, 'base', raw).trim()
}

function allowed(list: readonly string[] | null | undefined, id: string): boolean {
  if (list == null) return true
  return list.includes(id)
}

function pathCounts(id: ProviderId, setup: CloudCoachSetup): boolean {
  if (id === 'local') return false
  if (!allowed(setup.allowedProviders, id)) return false
  const model = coachPathModel(
    id,
    setup.providerModels ?? {},
    setup.providerModelsThinking ?? {},
    setup.providerModelsDeep ?? {}
  )
  return model.length > 0 && (ANY_PICK_COUNTS.includes(id) || !OPUS_MODEL.test(model))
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
