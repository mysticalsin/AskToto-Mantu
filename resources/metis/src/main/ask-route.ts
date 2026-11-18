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
import type { AskStart, Settings } from '@shared/ipc'
import type { ModelPolicyDocument } from '@shared/model-policy'
import { PROVIDERS, type ModelTier, type ProviderId } from '@shared/providers'
import type { CounterMetricId } from '@shared/responsiveness-metrics'
import { routeTier } from '@shared/routing'
import { personalKeyAllowed } from './company-key-policy'
import { getResponsivenessRecorder } from './infra/observability/responsiveness-recorder'
import { onDeviceAskRefusal, withOnDeviceGate } from './on-device-intent'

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
  /** No on-device model ships, so this is always false; the field stays for the plan's consumers. */
  localPrimaryEligible: boolean
  /** Why the request must not run, in words for the user; null when it may. */
  unavailable: string | null
}

/**
 * The ask's context gate widened with the on-device refusal. askStart hands it to the brain dispatch, which checks
 * it before and after its await for every provider and again in the provider-attempt hook, so the choice is read
 * once more after the last await.
 */
export const gateWithOnDevice = (gate: { refusal(): string | null }): { refusal(): string | null } =>
  withOnDeviceGate(gate)

/** An organisation list that names the on-device model and nothing else is local-only. */
export function isLocalOnlyOrg(orgAllowed: readonly string[] | null): boolean {
  return orgAllowed !== null && orgAllowed.length > 0 && orgAllowed.every((p) => p === 'local')
}

export function planAsk(input: AskPlanInput): AskPlan {
  const { req, settings: s } = input
  const requestedTier = routeTier(req, s.thinkingMode)
  // A profile that chose on-device processing sends nothing to a cloud provider, in any mode: every mode can carry
  // meeting text. The brain dispatch gate re-checks at send time (gateWithOnDevice).
  const onDevice = onDeviceAskRefusal()
  if (onDevice) return { tier: requestedTier, localPrimaryEligible: false, unavailable: onDevice }
  const capability = askCapabilityOf(req)
  if (!capability) return { tier: requestedTier, localPrimaryEligible: false, unavailable: null }
  const costCeiling: CostClass | null = s.thinkingMode === 'never' ? 'low' : null
  const decision = routeCapability({
    capability,
    requestedTier,
    costCeiling,
    localOnly: isLocalOnlyOrg(input.orgAllowed),
    localFirstAt: () => false,
    localLastResortAt: () => false,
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
    return { tier: requestedTier, localPrimaryEligible: false, unavailable: decision.message }
  }
  count(decision.localFirst ? 'router_local_first' : 'router_cloud_first')
  return { tier: decision.tier, localPrimaryEligible: decision.localFirst, unavailable: null }
}

/**
 * The provider an ask attempts first: an explicit providerOverride wins (Dust cascades, Spotlight Ref), else the
 * CLI-priority primary, else the user's globally active provider.
 */
export function pickPrimaryProvider(
  providerOverride: ProviderId | undefined,
  cliPrimary: ProviderId | undefined,
  activeProvider: ProviderId
): ProviderId {
  return providerOverride ?? cliPrimary ?? activeProvider
}

/**
 * Whether a request may fail over to a DIFFERENT provider when its primary can't answer. A request pinned to a
 * specific Dust agent (`agentOverride`) has no valid cross-provider target: that managed agent lives only in Dust,
 * so answering from another provider would return a reply that never touched the agent. A plain
 * `providerOverride: 'dust'` cascade without agentOverride is not pinned and still fails over.
 */
export function allowCrossProviderFailover(req: { agentOverride?: string }): boolean {
  return !req.agentOverride
}

/**
 * Whether a provider may answer on a company seat: a CLI the person connected, a provider the Operator funds, or the
 * workspace sign-in (Dust). A personal key never makes a provider a candidate.
 */
export function isCompanyAskRoute(provider: ProviderId, kind: string, funded: readonly string[]): boolean {
  return kind === 'cli' || funded.includes(provider) || personalKeyAllowed(provider)
}

/**
 * The failover target when the primary cannot answer, in the company order: another working CLI first, then an
 * Operator-funded provider. `usable` is the live verdict (not parked, budget left); `eligible` the static one.
 * Null means neither route has a taker and the caller falls to its own last passes.
 */
export function pickCompanyFailover(input: {
  cliOrder: readonly ProviderId[]
  funded: readonly string[]
  eligible: (p: ProviderId) => boolean
  usable: (p: ProviderId) => boolean
}): ProviderId | null {
  const ok = (p: ProviderId): boolean => input.eligible(p) && input.usable(p)
  const cli = input.cliOrder.find(ok)
  if (cli) return cli
  const funded = input.funded.find((p) => p in PROVIDERS && ok(p as ProviderId))
  return funded ? (funded as ProviderId) : null
}
