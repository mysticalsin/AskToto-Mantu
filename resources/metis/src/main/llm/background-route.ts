/**
 * The one provider order for background AI (recap, ingest, polish, translation, screen check).
 * It wraps the Ask route (`nextAskRoute`), so a background feature and a question can never disagree:
 * connected CLIs in last-clicked order, then one Operator-funded provider, then nothing. No personal key is
 * read; the seat never holds an LLM key, so `apiKey` is always empty.
 */
import type { Settings } from '@shared/ipc'
import {
  PROVIDERS,
  applyInteractiveGuardrail,
  resolveModelTier,
  type ModelTier,
  type ProviderId
} from '@shared/providers'
import { CLI_PROVIDER_IDS, nextAskRoute, resolvePortalCloudflareModel, workingCliOrder } from '@shared/ask-routing'
import { COMPANY_AI_NOT_SET_UP, COMPANY_AI_OFFLINE } from '@shared/company-ai-copy'
import { operatorVisionModel } from '@shared/operator-vision'
import type { ModelPolicyCapability } from '@shared/model-policy'
import { narrowAllowedForCapability, resolveManagedModel } from '../model-policy-client'
import type { StreamOptions } from './shared'

export type BackgroundCapability = Extract<ModelPolicyCapability, 'recap' | 'askChat'>

export type BackgroundCandidate = {
  provider: ProviderId
  kind: 'cli' | 'operator'
  model: string
  /** The tier the route resolved the model for; the Operator hop sends it. */
  tier: Extract<ModelTier, 'base' | 'deep'>
  operatorTransport?: { url: string; secret: string }
}

export interface BackgroundRouteDeps {
  getAllowedProviders(): string[] | null
  operatorFundedProviders(): string[]
  operatorAskTransport(s: Settings): { url: string; secret: string } | null
}

type CliProvider = (typeof CLI_PROVIDER_IDS)[number]

function modelFor(s: Settings, provider: ProviderId, tier: 'base' | 'deep'): string {
  const raw = resolveModelTier(provider, s.providerModels, s.providerModelsThinking, tier, s.providerModelsDeep)
  return tier === 'base' ? applyInteractiveGuardrail(provider, tier, raw) : raw
}

/** Candidates in the order a background call must try them. Empty means the company route is not available. */
export function pickBackgroundCandidates(
  s: Settings,
  opts: { capability: BackgroundCapability; tier: 'base' | 'deep'; vision?: boolean },
  deps: BackgroundRouteDeps
): BackgroundCandidate[] {
  const allowed = narrowAllowedForCapability(s, deps.getAllowedProviders(), opts.capability, [
    ...CLI_PROVIDER_IDS,
    'local'
  ])
  const clis: readonly CliProvider[] = workingCliOrder({
    cliConnected: s.cliConnected,
    lastClickedCli: s.lastClickedCli,
    allowed
  })
  const out: BackgroundCandidate[] = clis
    .filter((p) => !opts.vision || PROVIDERS[p].vision)
    .map((p) => ({ provider: p, kind: 'cli', model: modelFor(s, p, opts.tier), tier: opts.tier }))

  const transport = deps.operatorAskTransport(s)
  if (!transport) return out
  const route = nextAskRoute({
    cliConnected: s.cliConnected,
    allowed,
    exhausted: CLI_PROVIDER_IDS,
    fundedProviders: deps.operatorFundedProviders()
  })
  if (route.tier !== 'operator') return out
  const provider = route.provider as ProviderId
  let model = modelFor(s, provider, opts.tier)
  if (provider === 'cloudflare') model = resolvePortalCloudflareModel(model, opts.tier)
  model = resolveManagedModel(s, opts.capability, provider, model)
  if (opts.vision) model = operatorVisionModel(provider, model) ?? ''
  if (!model) return out
  return [...out, { provider, kind: 'operator', model, tier: opts.tier, operatorTransport: transport }]
}

/** The stream fields every background caller spreads into `createStream`. */
export function backgroundStreamFields(
  c: BackgroundCandidate
): Pick<StreamOptions, 'providerId' | 'kind' | 'apiKey' | 'viaOperator' | 'operatorTransport' | 'model' | 'tier'> {
  return {
    providerId: c.provider,
    kind: PROVIDERS[c.provider].kind,
    apiKey: '',
    viaOperator: c.kind === 'operator',
    operatorTransport: c.operatorTransport,
    model: c.model,
    tier: c.tier
  }
}

/**
 * Why a background call has no candidate. A seat with no Operator link or no funded provider is not set up: retrying
 * never helps, so it is told to ask its administrator. Any other empty route reads as the company AI being offline.
 */
export function backgroundUnavailableMessage(s: Settings, deps: BackgroundRouteDeps): string {
  return deps.operatorAskTransport(s) && deps.operatorFundedProviders().length > 0
    ? COMPANY_AI_OFFLINE
    : COMPANY_AI_NOT_SET_UP
}

/**
 * Candidates for the Settings screen self-check. It uploads a screenshot, so a seat whose active provider or vision
 * setting is on-device gets none: the self-check must not send a picture the user chose to keep on the device.
 */
export function pickVisionCheckCandidates(s: Settings, deps: BackgroundRouteDeps): BackgroundCandidate[] {
  if (s.provider === 'local' || s.localLlm.useFor.vision) return []
  return pickBackgroundCandidates(s, { capability: 'askChat', tier: 'base', vision: true }, deps)
}
