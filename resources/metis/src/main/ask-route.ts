/**
 * ask-route.ts — plugs the capability, cost and deadline router (shared/capability-router.ts, G29) into the ask seam.
 *
 * `planAsk` answers the two questions `askStart` used to answer with scattered `routeTier(...)` calls: which tier does
 * this request run at, and does the on-device model take the first attempt. It also says when the request must not run
 * at all (local-only that the on-device model cannot serve, a managed fleet with no approved model), with copy the user
 * can act on. The hedged race, the failover order, Private View and the existing eligibility predicates are untouched:
 * they keep reading the tier and the local-first decision this returns.
 *
 * Recap and summary are not routed here (they have their own policy path); they get the old answer unchanged.
 */
import { CLI_PROVIDER_IDS } from '@shared/ask-routing'
import { askCapabilityOf, routeCapability, type CostClass } from '@shared/capability-router'
import {
  cliFailureKind,
  interactiveSurfaceModel,
  type InteractiveRoute,
  type InteractiveRouteInput
} from '@shared/interactive-surface-model'
import { PORTAL_CF_DEEPSEEK_FLASH, PORTAL_CF_DEEPSEEK_PRO } from '@shared/ask-routing'
import type { AskStart, Settings } from '@shared/ipc'
import type { ModelPolicyDocument } from '@shared/model-policy'
import { PROVIDERS, isOpusModelId, type ModelTier, type ProviderId } from '@shared/providers'
import { hasSavedKey } from './key-presence'
import type { CounterMetricId } from '@shared/responsiveness-metrics'
import { routeTier } from '@shared/routing'
import { getResponsivenessRecorder } from './infra/observability/responsiveness-recorder'
import {
  localAnswerFloorEligibleFor,
  localFallbackEligibleFor,
  localPrimaryEligibleFor,
  localVisionPrivacyRequired,
  pickPrimaryProvider
} from './llm/local-routing'

/**
 * Precedence for an interactive ask:
 * 1. Screenshot on-device, Local-first, and an explicit provider override choose the processor.
 * 2. CLI, then a saved Anthropic key, then the company provider, only inside that selected and allowed processor.
 * 3. An org model pin replaces a locked cloud model. It does not move a local or CLI seat onto another provider.
 */
/** The ask handler's primary choice: local and an override beat the cloud chain. */
export function selectAskPrimary(input: {
  surfaceProvider: string | null
  localPrimaryEligible: boolean
  localVisionRequired: boolean
  providerOverride?: string
  allowed: string[] | null
  cliPrimary?: ProviderId
  activeProvider: ProviderId
}): ProviderId {
  const picked = pickPrimaryProvider(
    input.providerOverride as ProviderId | undefined,
    input.localPrimaryEligible,
    input.cliPrimary,
    input.activeProvider,
    input.localVisionRequired
  )
  const chainOk =
    !!input.surfaceProvider &&
    !input.localVisionRequired &&
    !input.localPrimaryEligible &&
    !input.providerOverride &&
    (input.allowed == null || input.allowed.includes(input.surfaceProvider))
  return (chainOk ? input.surfaceProvider : picked) as ProviderId
}

/** A locked Haiku or Sonnet stays there. The on-device model does not start. */
export function coachAskModel(lockedModel: string | null | undefined): boolean {
  return !lockedModel
}

export const ASK_ROUTE_PRECEDENCE = [
  'screenshot-on-device',
  'local-first',
  'provider-override',
  'selected-processor-chain',
  'org-model-pin'
] as const

export interface AskMetrics {
  increment(id: CounterMetricId): void
}

/** The ask path's counter sink: the process-wide G12 recorder, resolved when used. Counts only. */
export const askMetrics: AskMetrics = { increment: (id) => getResponsivenessRecorder().increment(id) }

export interface AskPlanInput {
  req: AskStart
  settings: Settings
  /** The allowlist after the fleet policy narrowed it (what every eligibility check already reads). */
  allowed: string[] | null
  /** The admin-managed allowlist as the organisation wrote it (`null` is unrestricted). */
  orgAllowed: string[] | null
  /** The verified fleet policy, or null when the organisation has none. */
  policy: ModelPolicyDocument | null
  metrics?: AskMetrics
}

export interface AskPlan {
  tier: ModelTier
  /** The on-device model takes the first attempt (the old `localPrimaryEligibleFor` result at the final tier). */
  localPrimaryEligible: boolean
  /** Why the request must not run, in words for the user; null when it may. */
  unavailable: string | null
  /** Coach and top bar: chosen model id. Null for recap and other modes. */
  lockedModel: string | null
  /** Provider for that model. Null when the surface is not locked. */
  surfaceProvider: string | null
  /** Inputs needed to retry once if the CLI fails. */
  surfaceInput: InteractiveRouteInput | null
  /** Set after one CLI-to-API retry so it cannot loop. */
  surfaceRetried?: boolean
}

/** An organisation list that names the on-device model and nothing else is local-only. */
export function isLocalOnlyOrg(orgAllowed: readonly string[] | null): boolean {
  return orgAllowed !== null && orgAllowed.length > 0 && orgAllowed.every((p) => p === 'local')
}

function companyModelsFor(
  provider: string,
  saved?: Partial<Record<string, string>> | null,
  think?: Partial<Record<string, string>> | null
): { regular: string; heavier: string } | null {
  const pinned = (saved?.[provider] || '').trim()
  const pinnedThink = (think?.[provider] || '').trim()
  if (provider === 'cloudflare' && !pinned) {
    const heavier = pinnedThink && !isOpusModelId(pinnedThink) ? pinnedThink : PORTAL_CF_DEEPSEEK_PRO
    return { regular: PORTAL_CF_DEEPSEEK_FLASH, heavier }
  }
  const def = PROVIDERS[provider as ProviderId]
  if (!def && !pinned) return null
  const regular = pinned || def?.fastModel || def?.defaultModel || ''
  if (!regular || isOpusModelId(regular)) return null
  const heavierRaw = pinnedThink || def?.thinkModel || regular
  return { regular, heavier: isOpusModelId(heavierRaw) ? regular : heavierRaw }
}

function surfaceInput(
  s: AskPlanInput['settings'],
  req: AskPlanInput['req'],
  tier: 'base' | 'think' | 'deep'
): InteractiveRouteInput | null {
  if (typeof s.provider !== 'string' || !s.provider) return null
  const cli = s.provider !== 'openai' && s.cliConnected?.['claude-cli'] === true
  const company = s.provider === 'claude-cli' ? 'cloudflare' : s.provider
  const models = companyModelsFor(company, s.providerModels, s.providerModelsThinking)
  if (!models && !cli) return null
  return {
    extraHardThinking: s.extraHardThinking === true,
    cliConnected: cli,
    cliFailure: null,
    hasAnthropicKey: (cli || s.provider === 'anthropic' || s.provider === 'claude-cli') && hasSavedKey('anthropic'),
    companyProvider: models ? company : null,
    companyModels: models,
    tier,
    mode: req.mode,
    prompt: req.prompt,
    thinkingMode: s.thinkingMode
  }
}

/** One CLI failure retries the same tier on the API or the company provider. */
export function retrySurfaceAfterCli(
  input: InteractiveRouteInput | null,
  message: string
): Extract<InteractiveRoute, { ok: true }> | null {
  if (!input) return null
  const failure = cliFailureKind(message)
  if (!failure) return null
  const next = interactiveSurfaceModel({ ...input, cliFailure: failure })
  return next.ok && next.provider !== 'claude-cli' ? next : null
}

export function planAsk(input: AskPlanInput): AskPlan {
  const { req, settings: s, allowed } = input
  const requestedTier = routeTier(req, s.thinkingMode)
  const localFirst = localPrimaryEligibleFor(req, s, requestedTier, allowed)
  const visionLocal = localVisionPrivacyRequired(req, s)
  const override = typeof req.providerOverride === 'string' && req.providerOverride.length > 0
  const held = visionLocal || localFirst || override || s.routingMode === 'local'
  const seat = held ? null : surfaceInput(s, req, requestedTier)
  const coachLock = req.mode === 'suggest' && seat ? interactiveSurfaceModel(seat) : null
  const barLock = (req.mode === 'answer' || req.mode === 'vision') && seat ? interactiveSurfaceModel(seat) : null
  let surface = coachLock ?? barLock
  if (surface?.ok === true && allowed != null && !allowed.includes(surface.provider)) surface = null
  const lockedModel = surface?.ok === true ? surface.model : null
  const surfaceProvider = surface?.ok === true ? surface.provider : null
  let lockedError = surface && surface.ok === false ? surface.error : null
  if (!lockedError && visionLocal && !localFirst) {
    lockedError = 'Métis Local could not process this screenshot on this device. Nothing was sent to a cloud provider.'
  }
  if (!lockedError && s.routingMode === 'local' && !localFirst && !visionLocal) {
    lockedError = 'The on-device model is required for this. Nothing was sent.'
  }
  const capability = askCapabilityOf(req)
  if (lockedError) {
    return {
      tier: requestedTier,
      localPrimaryEligible: false,
      unavailable: lockedError,
      lockedModel: null,
      surfaceProvider: null,
      surfaceInput: seat
    }
  }
  if (!capability) {
    return {
      tier: requestedTier,
      localPrimaryEligible: localPrimaryEligibleFor(req, s, requestedTier, allowed),
      unavailable: null,
      lockedModel,
      surfaceProvider,
      surfaceInput: seat
    }
  }
  const costCeiling: CostClass | null = s.thinkingMode === 'never' ? 'low' : null
  const decision = routeCapability({
    capability,
    requestedTier,
    costCeiling,
    localOnly: isLocalOnlyOrg(input.orgAllowed),
    localFirstAt: (tier) => localPrimaryEligibleFor(req, s, tier, allowed),
    localLastResortAt: (tier) =>
      localFallbackEligibleFor(req, s, tier, allowed) || localAnswerFloorEligibleFor(req, s, allowed),
    policy: input.policy,
    orgAllowed: input.orgAllowed,
    cliReady: CLI_PROVIDER_IDS.some((id) => s.cliConnected[id] === true)
  })
  const count = (id: CounterMetricId): void => {
    try {
      ;(input.metrics ?? askMetrics).increment(id)
    } catch {
      // a metric must never affect an ask
    }
  }
  if (decision.kind === 'unavailable') {
    count('router_unavailable')
    return {
      tier: requestedTier,
      localPrimaryEligible: false,
      unavailable: decision.message,
      lockedModel: null,
      surfaceProvider: null,
      surfaceInput: null
    }
  }
  count(decision.localFirst ? 'router_local_first' : 'router_cloud_first')
  return {
    tier: decision.tier,
    localPrimaryEligible: decision.localFirst,
    unavailable: null,
    lockedModel,
    surfaceProvider,
    surfaceInput: seat
  }
}
