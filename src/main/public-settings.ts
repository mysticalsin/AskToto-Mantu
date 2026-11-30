import { app } from 'electron'
import type { PublicSettings, Settings } from '@shared/ipc'
import { redactCredentialSettings } from '@shared/credential-inventory'
import { CLI_PROVIDER_IDS, nextAskRoute } from '@shared/ask-routing'
import { PROVIDERS, providerBaseUrl, requiresUserBaseUrl, resolveModelTier, type ProviderId } from '@shared/providers'
import { operatorUrlForDisplay, resolveOperatorBaseUrl } from '@shared/operator'
import { operatorVisionModel } from '@shared/operator-vision'
import {
  getSettings,
  getLockedKeys,
  getAllowedProviders,
  getEnvKeyProviders,
  hasApiKey,
  hasKeysMap,
  dustSelectedAgentVision,
  getAdminLocalSpeechPackPolicy
} from './store'
import { encryptionView } from './secrets'
import { unhealthyProviders } from './llm/provider-health'
import { localBaseReady, resolveRoutingMode } from './llm/local-routing'
import { operatorFundedProviders } from './operator-ingest'
import { operatorReportingSnapshot } from './operator-enrollment-runtime'
import { operatorManaged } from './operator-seat'
import {
  modelPolicyCapabilitiesForSettings,
  narrowAllowedForCapability,
  resolveLocalSpeechPackPolicy
} from './model-policy-client'
import { resolveMeetingsFolder } from './transcripts'
import { embeddedCloudflareKeyAvailable } from './embedded-cloudflare-key'

export function buildPublicSettings(deps: {
  loginItemOpenAtLogin: (s: Settings) => boolean
  contentProtectionOn: () => boolean
  privateViewOn: () => boolean
  lastFailover: PublicSettings['lastFailover']
  screenCanRun: () => boolean
  localRuntimeRunning: () => boolean
  localRuntimeState: () => PublicSettings['localRuntimeState']
}): PublicSettings {
  const s = getSettings()
  const loginItemOpenAtLogin = deps.loginItemOpenAtLogin(s)
  // Active provider is usable: key present AND any provider-specific setup done (Dust needs a workspace +
  // a chosen base agent; custom needs an https base URL). Drives the add-key CTA so it only shows when the
  // app genuinely can't answer yet — not when a key for a DIFFERENT provider exists.
  const activeDef = PROVIDERS[s.provider]
  // Org allowlist (null = unrestricted) — the SAME source of truth askStart's attempt()/failover() enforce
  // at request time. Folding it in here keeps UI readiness from drifting out of sync with what's actually
  // allowed to answer (previously a blocked provider could show "ready" with no setup CTA, then reject
  // every ask).
  const allowed = narrowAllowedForCapability(s, getAllowedProviders(), 'askChat', [...CLI_PROVIDER_IDS, 'local'])
  const funded = operatorFundedProviders()
  const managedVisionReady = (p: ProviderId): boolean =>
    !hasApiKey(p) &&
    funded.includes(p) &&
    !!operatorVisionModel(
      p,
      resolveModelTier(p, s.providerModels, s.providerModelsThinking, 'base', s.providerModelsDeep)
    )
  const providerVisionReady = (p: ProviderId): boolean =>
    p === 'dust'
      ? dustSelectedAgentVision(s.providerModels.dust)
      : hasApiKey(p) || PROVIDERS[p].kind === 'cli'
        ? PROVIDERS[p].vision
        : managedVisionReady(p)
  const providerReady =
    ((!allowed || allowed.includes(s.provider)) &&
      (activeDef.kind === 'cli'
        ? !!s.cliConnected[s.provider]
        : hasApiKey(s.provider) &&
          (s.provider === 'dust'
            ? !!s.dustWorkspaceId.trim() && !!s.providerModels.dust
            : s.provider === 'custom'
              ? /^https:\/\//i.test(s.customBaseUrl) && !!s.providerModels.custom
              : // Cloudflare ships a default model but NO endpoint (the operator's own Worker), so the
                // https URL is the whole extra setup step. Unlike Custom it needs no model check —
                // resolveModelTier always yields the registry default.
                s.provider === 'cloudflare'
                ? /^https:\/\//i.test(s.cloudflareBaseUrl)
                : true))) ||
    nextAskRoute({
      cliConnected: s.cliConnected,
      lastClickedCli: s.lastClickedCli,
      allowed,
      fundedProviders: operatorFundedProviders()
    }).tier !== 'fail'
  // Métis Local readiness (PLAN.md §4.3) — task-independent base, then one per in-scope task. Derived by
  // local-routing.ts's localBaseReady() so this snapshot and the live routing decision (attempt()/
  // pickFailover below) can never drift apart.
  const localReady = localBaseReady(s, allowed)
  // routingMode:'local' is a standing opt-in for every in-scope mode (see localPrimaryEligibleFor) —
  // the per-task useFor toggles are only required under 'auto'. Without this, Settings → Routing mode
  // → Local left the readiness chips and requireProvider() gates claiming Local was off.
  const routingLocal = resolveRoutingMode(s) === 'local'
  const localSuggestReady = localReady && (s.localLlm.useFor.suggest || routingLocal)
  const localSummaryReady = localReady && (s.localLlm.useFor.summary || routingLocal)
  const localVisionReady = localReady && (s.localLlm.useFor.vision || routingLocal)
  // "Local as safety net" is live: with zero cloud/CLI configured, meeting indexing and — through the
  // absolute floor — asks of ANY mode still run on-device (askStart's fallback seams + brain/ingest.ts's
  // last-resort candidate). Surfaced so renderer readiness gates match what routing will actually do:
  // this one flag is what tells the renderer not to demand an API key it does not need (MQA-242).
  const localFallbackReady = localReady && s.localLlm.fallback
  return {
    ...redactCredentialSettings(s), // every secret in the inventory is blanked; presence flags follow below
    operatorConfigured: operatorManaged(s),
    operatorEffectiveUrl: operatorUrlForDisplay(resolveOperatorBaseUrl(s)), // main sees METIS_OPERATOR_URL; origin+path only
    operatorReporting: operatorReportingSnapshot().status,
    operatorLegacyCredentialConfigured: !!s.operatorIngestSecret.trim(),
    hasApiKey: hasApiKey(s.provider),
    // Reflect the value actually applied to the window, not the raw stored setting — otherwise a dev
    // process running with ASKTOTO_DISABLE_CP would show "Content protection: On" in Settings while
    // capture protection is really off.
    contentProtection: deps.contentProtectionOn(),
    // Same rule for the stronger switch: the Privacy toggle must show what capture actually obeys.
    privateView: deps.privateViewOn(),
    // MQA-261: does a shipped key exist to fall back on? The renderer pairs this with
    // hasKeys.cloudflare to decide whether to offer a restore — available AND not currently stored.
    embeddedCloudflareKeyAvailable: embeddedCloudflareKeyAvailable(),
    providerReady,
    // gates screen-ask so shots never hit a non-vision model — ORs localVisionReady so a local-only setup
    // (no cloud provider configured at all) still counts as vision-ready. localFallbackReady counts too:
    // askStart's zero-config safety net routes a keyless vision ask to the on-device model.
    visionReady: (providerReady && providerVisionReady(s.provider)) || localVisionReady || localFallbackReady,
    // "Some configured provider can read images" — not necessarily the ACTIVE one. Mirrors the failover
    // candidate test (~1287): a keyed/CLI-connected provider with vision. Lets the renderer route a
    // screen-ask/quick-action to capture even when the active provider (e.g. Dust) is text-only, because
    // the main process transparently fails the vision turn over to this provider instead of dead-ending.
    // ORs localVisionReady for the same local-only-setup reason as visionReady above.
    // Dust's vision capability depends on the selected agent's underlying model, not the static
    // PROVIDERS.dust.vision flag (same distinction askStart's providerVisionOk makes) — consult
    // dustSelectedAgentVision for Dust so a vision-capable Dust agent isn't hidden behind a stale flag.
    visionAvailable:
      (Object.keys(PROVIDERS) as ProviderId[]).some(
        (p) =>
          providerVisionReady(p) &&
          (!allowed || allowed.includes(p)) &&
          (PROVIDERS[p].kind === 'cli' ? !!s.cliConnected[p] : hasApiKey(p) || operatorFundedProviders().includes(p)) &&
          // A key alone is not reachability. Cloudflare (and custom) answer at an endpoint the operator
          // supplies, so a stored METIS_PROXY_KEY with no Worker URL yet is a provider that can never be
          // reached — and advertising vision on it makes the app CAPTURE THE USER'S SCREEN, and prewarm
          // more captures, for a request that cannot be sent. Same gate providerReady already applies.
          (managedVisionReady(p) || !requiresUserBaseUrl(p) || !!providerBaseUrl(p, s))
      ) ||
      localVisionReady ||
      localFallbackReady,
    localReady,
    localSuggestReady,
    localSummaryReady,
    localVisionReady,
    localFallbackReady,
    // MQA-004: the honest counterpart to providerReady — which providers actually REJECTED their
    // credentials recently, so the UI can say "your key stopped working" instead of claiming ready.
    unhealthyProviders: unhealthyProviders(),
    lastFailover: deps.lastFailover,
    // Background on-device screen pre-analysis can actually run. Asked of the ENGINE, never recomputed
    // here: the old `s.backgroundScreenContext && localReady` copy missed the macOS OCR engine (Settings
    // said "not running" while it captured every 6s) and could not see a dead foreground watcher at all.
    backgroundScreenReady: deps.screenCanRun(),
    // Live sidecar process state (distinct from localReady's eligibility check) — drives the Local AI
    // card's status line only. localRuntimeState is the precise tri-state (stopped/starting/running/
    // unavailable) so the card can distinguish a normal idle stop from a session-long 'unavailable'
    // lockout; localRuntimeRunning is kept for existing boolean consumers.
    localRuntimeRunning: deps.localRuntimeRunning(),
    localRuntimeState: deps.localRuntimeState(),
    hasKeys: hasKeysMap(),
    ...encryptionView(),
    resolvedMeetingsFolder: resolveMeetingsFolder(s),
    managedKeys: getLockedKeys(),
    envKeys: getEnvKeyProviders(),
    loginItemOpenAtLogin,
    version: app.getVersion(),
    allowedProviders: allowed, // org allowlist (null = unrestricted); surfaced so the picker matches enforcement
    modelPolicyCapabilities: modelPolicyCapabilitiesForSettings(s),
    localSpeechPack: resolveLocalSpeechPackPolicy(s, getAdminLocalSpeechPackPolicy())
  }
}
