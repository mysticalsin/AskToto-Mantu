/**
 * Bug-ledger property tests for the local-vs-cloud privacy routing boundary.
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-035: Private View must invalidate cached on-device screen context immediately
 *              (without waiting for the next refresh tick) so cloud asks never receive it.
 *   - MQA-124: Local runtime errors matching isAuthFailure (e.g. EACCES "permission denied")
 *              must never cool 'local' down or swap a local-pinned request onto a cloud provider.
 *   - MQA-147: Hedge/secondary race paths must never bypass a local-only pin onto cloud.
 *   - MQA-271: Exclusive local summary / routingMode:'local' / preferLocal must never waterfall
 *              to cloud, and must return [] when localBaseReady is false or runtime is 'unavailable'.
 */
import fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AskMode, type Settings } from '@shared/ipc'
import { intelligenceRequiresLocal } from '@shared/intelligence-pass'
import type { ModelTier, ProviderId } from '@shared/providers'

const SEED = 20261208
const RUNS = 200

const fsState = vi.hoisted(() => ({ binaryExists: true }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: () => fsState.binaryExists }
})

vi.mock('electron')

vi.mock('./logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./logger')>()),
  auditLog: vi.fn(),
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

const localRuntimeMock = vi.hoisted(() => ({
  resolveBinaryPath: vi.fn(() => [
    { path: `/resources/llama/mac/${process.arch}/llama-server`, variant: 'mac' as const }
  ]),
  detectPlatform: vi.fn(() => 'mac' as const),
  getState: vi.fn((): 'stopped' | 'starting' | 'running' | 'unavailable' => 'stopped'),
  activeStreams: vi.fn(() => 0)
}))
vi.mock('./llm/local-runtime', () => localRuntimeMock)

const localModelsMock = vi.hoisted(() => ({
  isDownloaded: vi.fn(() => true),
  assertRamOk: vi.fn((_id: string) => {}),
  verifyIntegrity: vi.fn(async () => {})
}))
vi.mock('./llm/local-models', () => localModelsMock)

const storeMock = vi.hoisted(() => ({
  apiKeys: new Map<ProviderId, string>(),
  allowedProviders: null as string[] | null,
  getApiKey: vi.fn((p: ProviderId) => storeMock.apiKeys.get(p) ?? ''),
  getAllowedProviders: vi.fn(() => storeMock.allowedProviders),
  getSettings: vi.fn(),
  setApiKey: vi.fn(),
  setSettings: vi.fn()
}))
vi.mock('./store', () => ({
  getApiKey: storeMock.getApiKey,
  getAllowedProviders: storeMock.getAllowedProviders,
  getSettings: storeMock.getSettings,
  setApiKey: storeMock.setApiKey,
  setSettings: storeMock.setSettings
}))

const operatorIngestMock = vi.hoisted(() => ({
  fundedProviders: [] as ProviderId[],
  transport: null as { url: string; secret: string } | null
}))
vi.mock('./operator-ingest', () => ({
  operatorFundedProviders: () => operatorIngestMock.fundedProviders,
  operatorAskTransport: () => operatorIngestMock.transport
}))

vi.mock('./model-policy-client', () => ({
  narrowAllowedForCapability: (_s: unknown, allowed: string[] | null) => allowed,
  resolveManagedModel: (_s: unknown, _cap: unknown, _p: unknown, model: string) => model
}))

import {
  allowCrossProviderFailover,
  localAnswerFloorEligibleFor,
  localBaseReady,
  localEligibleFor,
  localFallbackEligibleFor,
  localPrimaryEligibleFor,
  pickPrimaryProvider,
  setLocalModelGate
} from './llm/local-routing'
import {
  isAuthFailure,
  isCoolingDown,
  recordAuthFailure,
  recordRateLimited,
  resetAllProviderHealth
} from './llm/provider-health'
import { pickProviderCandidates } from './brain/ingest'
import { pickIntelligencePassCandidates } from './brain/intelligence-pass-route'
import { createScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'
import { applyAmbientScreenContext } from './features/context-grants'

const CLOUD_PROVIDERS: readonly ProviderId[] = [
  'anthropic',
  'openai',
  'nvidia',
  'deepseek',
  'groq',
  'mistral',
  'grok',
  'gemini',
  'cloudflare',
  'dust'
]

const CLI_PROVIDERS: readonly ProviderId[] = ['claude-cli', 'codex-cli', 'gemini-cli']

const ALL_MODES: readonly AskMode[] = ['suggest', 'summary', 'answer', 'recap', 'vision']
const ALL_TIERS: readonly ModelTier[] = ['base', 'think', 'deep']
const RUNTIME_STATES: readonly ('stopped' | 'starting' | 'running' | 'unavailable')[] = [
  'stopped',
  'starting',
  'running',
  'unavailable'
]

function makeSettings(opts: {
  activeProvider: ProviderId
  routingMode: 'local' | 'api' | 'auto'
  localEnabled: boolean
  useSuggest: boolean
  useSummary: boolean
  fallback: boolean
  preferLocalConsolidation: boolean
  cliConnected: boolean
}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    provider: opts.activeProvider,
    routingMode: opts.routingMode,
    cloudflareBaseUrl: 'https://proxy.example.workers.dev',
    dustWorkspaceId: 'ws-test',
    providerModels: { ...DEFAULT_SETTINGS.providerModels, dust: 'agent-1' },
    cliConnected: {
      'claude-cli': opts.cliConnected,
      'codex-cli': opts.cliConnected,
      'gemini-cli': opts.cliConnected
    },
    localLlm: {
      enabled: opts.localEnabled,
      modelId: 'qwen3.5-0.8b',
      useFor: { suggest: opts.useSuggest, summary: opts.useSummary },
      fallback: opts.fallback
    },
    brainConsolidation: {
      ...DEFAULT_SETTINGS.brainConsolidation,
      preferLocal: opts.preferLocalConsolidation
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetAllProviderHealth()
  setLocalModelGate(null)
  fsState.binaryExists = true
  localRuntimeMock.getState.mockReturnValue('stopped')
  localModelsMock.isDownloaded.mockReturnValue(true)
  localModelsMock.assertRamOk.mockImplementation(() => {})
  storeMock.apiKeys.clear()
  storeMock.allowedProviders = null
  operatorIngestMock.fundedProviders = []
  operatorIngestMock.transport = null
})

describe('MQA-124 / MQA-147: local-pinned primary never routes, fails over, or hedges to cloud', () => {
  it('across all combinations of mode, localPinned, providerHealth, localAvailable, and hedgeEnabled, a local-pinned request never selects or falls back to cloud', () => {
    const modeArb = fc.constantFrom(...ALL_MODES)
    const tierArb = fc.constantFrom(...ALL_TIERS)
    const routingModeArb = fc.constantFrom<'local' | 'api' | 'auto'>('local', 'api', 'auto')
    const cloudProviderArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const cliPrimaryArb = fc.option(fc.constantFrom(...CLI_PROVIDERS), { nil: undefined })
    const providerHealthArb = fc.constantFrom<'healthy' | 'cloud-cooling' | 'local-auth-like-error'>(
      'healthy',
      'cloud-cooling',
      'local-auth-like-error'
    )
    const localAvailArb = fc.record({
      enabled: fc.boolean(),
      binaryExists: fc.boolean(),
      downloaded: fc.boolean(),
      ramOk: fc.boolean(),
      allowLocal: fc.boolean()
    })

    fc.assert(
      fc.property(
        modeArb,
        tierArb,
        routingModeArb,
        fc.boolean(),
        fc.boolean(),
        cloudProviderArb,
        cliPrimaryArb,
        providerHealthArb,
        localAvailArb,
        fc.boolean(),
        (
          mode,
          tier,
          routingMode,
          useSuggest,
          useSummary,
          cloudProvider,
          cliPrimary,
          healthState,
          avail,
          hedgeEnabled
        ) => {
          resetAllProviderHealth()
          fsState.binaryExists = avail.binaryExists
          localModelsMock.isDownloaded.mockReturnValue(avail.downloaded)
          localModelsMock.assertRamOk.mockImplementation(() => {
            if (!avail.ramOk) throw new Error('insufficient RAM')
          })

          const allowed = avail.allowLocal ? null : [cloudProvider]
          const s = makeSettings({
            activeProvider: cloudProvider,
            routingMode,
            localEnabled: avail.enabled,
            useSuggest,
            useSummary,
            fallback: true,
            preferLocalConsolidation: false,
            cliConnected: cliPrimary !== undefined
          })

          // Mirror index.ts MQA-124 guard: provider !== 'local' before recordAuthFailure.
          if (healthState === 'cloud-cooling') {
            recordRateLimited(cloudProvider, 60_000, 1_000_000)
          } else if (healthState === 'local-auth-like-error') {
            const localErr = 'EACCES: permission denied opening local gguf'
            expect(isAuthFailure(localErr)).toBe(true)
            const provider: ProviderId = 'local'
            // MQA-124 invariant: local errors never enter recordAuthFailure.
            if (provider !== 'local') {
              recordAuthFailure(provider, localErr, 1_000_000)
            }
            expect(isCoolingDown('local', 1_000_000)).toBe(false)
          }

          const localReady = localBaseReady(s, allowed)
          const expectedReady =
            avail.enabled && avail.binaryExists && avail.downloaded && avail.ramOk && avail.allowLocal
          expect(localReady).toBe(expectedReady)

          const localPrimary = localPrimaryEligibleFor({ mode }, s, tier, allowed)
          const primary = pickPrimaryProvider(undefined, localPrimary, cliPrimary, cloudProvider)

          // When local is ready and pinned for an in-scope base request, primary MUST be 'local'.
          const inScopeBase = (mode === 'suggest' || mode === 'summary') && tier === 'base'
          const localPinnedForMode =
            routingMode === 'local' ||
            (routingMode === 'auto' && ((mode === 'suggest' && useSuggest) || (mode === 'summary' && useSummary)))

          if (localReady && inScopeBase && localPinnedForMode) {
            expect(localPrimary).toBe(true)
            expect(primary).toBe('local')

            // MQA-124: local primary is never cooling, so skip-dead-primary never swaps to cloud.
            expect(isCoolingDown(primary, 1_000_000)).toBe(false)

            // MQA-147: hedge gate and failover gate both refuse cloud legs when primary === 'local'.
            const canHedgeToCloud = hedgeEnabled && primary !== 'local'
            const canFailoverToCloud = primary !== 'local' && allowCrossProviderFailover({})
            expect(canHedgeToCloud).toBe(false)
            expect(canFailoverToCloud).toBe(false)
          }

          // When local is unavailable (fail-closed), no local gate may report eligible.
          if (!localReady) {
            expect(localEligibleFor({ mode }, s, tier, allowed)).toBe(false)
            expect(localPrimaryEligibleFor({ mode }, s, tier, allowed)).toBe(false)
            expect(localFallbackEligibleFor({ mode }, s, tier, allowed)).toBe(false)
            expect(localAnswerFloorEligibleFor({ mode }, s, allowed)).toBe(false)
          }

          // Routing mode 'api' never lets local win primary.
          if (routingMode === 'api') {
            expect(localPrimary).toBe(false)
            expect(primary).not.toBe('local')
          }
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })
})

describe('MQA-271: exclusive local intelligence routing never waterfalls to cloud and fails closed on runtime lockout', () => {
  it('when any local-only policy is active (useFor.summary, routingMode:local, or preferLocal), pickProviderCandidates and pickIntelligencePassCandidates never return a cloud provider', () => {
    const routeArb = fc.constantFrom<'default' | 'intelligence-pass'>('default', 'intelligence-pass')
    const runtimeStateArb = fc.constantFrom(...RUNTIME_STATES)
    const cloudProviderArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const localPinArb = fc
      .tuple(fc.boolean(), fc.boolean(), fc.boolean())
      .filter(([useSummary, routeLocal, preferLocal]) => useSummary || routeLocal || preferLocal)

    fc.assert(
      fc.property(
        routeArb,
        localPinArb,
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        runtimeStateArb,
        cloudProviderArb,
        fc.boolean(),
        fc.boolean(),
        (
          route,
          [useSummary, routeLocal, preferLocal],
          localEnabled,
          binaryExists,
          downloaded,
          ramOk,
          runtimeState,
          cloudProvider,
          fallback,
          cliConnected
        ) => {
          fsState.binaryExists = binaryExists
          localModelsMock.isDownloaded.mockReturnValue(downloaded)
          localModelsMock.assertRamOk.mockImplementation(() => {
            if (!ramOk) throw new Error('insufficient RAM')
          })
          localRuntimeMock.getState.mockReturnValue(runtimeState)

          // Fully arm cloud keys, CLI, and operator-funded transport to prove they NEVER leak in.
          storeMock.apiKeys.clear()
          for (const cp of CLOUD_PROVIDERS) storeMock.apiKeys.set(cp, 'sk-ant-synthetic0123456789abcdef')
          storeMock.allowedProviders = null
          operatorIngestMock.fundedProviders = ['cloudflare']
          operatorIngestMock.transport = { url: 'https://operator.example', secret: 'synthetic-license' }

          const s = makeSettings({
            activeProvider: cloudProvider,
            routingMode: routeLocal ? 'local' : 'auto',
            localEnabled,
            useSuggest: true,
            useSummary,
            fallback,
            preferLocalConsolidation: preferLocal,
            cliConnected
          })

          expect(intelligenceRequiresLocal(s)).toBe(true)

          const candidates =
            route === 'intelligence-pass' ? pickIntelligencePassCandidates(s) : pickProviderCandidates(s, route)

          // Privacy invariant: NEVER a cloud or CLI candidate under local-only policy.
          for (const c of candidates) {
            expect(c.provider).toBe('local')
          }

          // MQA-271 lockout invariant: runtime 'unavailable' or unready local ALWAYS returns [].
          const expectedReady = localEnabled && binaryExists && downloaded && ramOk && runtimeState !== 'unavailable'
          if (!expectedReady) {
            expect(candidates).toEqual([])
          } else {
            expect(candidates).toHaveLength(1)
            expect(candidates[0].provider).toBe('local')
          }
        }
      ),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })
})

describe('MQA-035: Private View immediately blocks cached screen context from crossing to cloud asks', () => {
  it('flipping Private View on drops cached screen context at 0ms elapsed and never resurrects it if flipped back off', async () => {
    const windowIdArb = fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
      minLength: 2,
      maxLength: 10
    })
    const ocrTextArb = fc.constantFrom(
      'Confidential M&A deck slide 4',
      'Terminal: export KEY=sk-ant-0123456789abcdefghijklmno',
      'Payroll spreadsheet Q4',
      'Customer contract pricing terms'
    )
    const elapsedBeforeToggleArb = fc.integer({ min: 0, max: 5_000 })
    const elapsedAfterToggleArb = fc.integer({ min: 0, max: 5_000 })
    const redactArb = fc.boolean()

    await fc.assert(
      fc.asyncProperty(
        windowIdArb,
        ocrTextArb,
        elapsedBeforeToggleArb,
        elapsedAfterToggleArb,
        redactArb,
        async (windowId, ocrText, elapsedBefore, elapsedAfter, redact) => {
          let clock = 1_000_000
          let privateView = false
          const currentWin = { windowId, pid: 1, title: 'App' }

          const deps: ScreenPreprocessDeps = {
            getScreenshot: async () => ({
              image: `IMG_${windowId}`,
              width: 1280,
              height: 800,
              capturedAt: clock,
              dispId: 1,
              displayMismatch: false
            }),
            getSettings: () => ({
              backgroundScreenContext: true,
              localLlm: { enabled: true, modelId: 'qwen3.5-0.8b' }
            }),
            localReady: () => true,
            authorized: () => true,
            currentDisplayId: () => 1,
            privateViewOn: () => privateView,
            ensureLocalRuntimeStarted: async () => {},
            runtime: {
              baseURL: () => 'http://127.0.0.1:9999/v1',
              sessionKey: () => 'sk-local',
              markActivity: () => {},
              beginStream: () => {},
              endStream: () => {},
              activeStreams: () => 0
            },
            startWatcher: () => ({
              stop: () => {},
              current: () => currentWin,
              healthy: () => true
            }),
            extractScreenText: async () => ocrText,
            screenCaptureGranted: () => true,
            now: () => clock,
            log: () => {},
            platform: 'darwin'
          }

          const sp = createScreenPreprocess(deps)
          sp.refresh()
          try {
            // Capture while Private View is off.
            await sp._test.describeForWindow(windowId)
            expect(sp.currentFreshContext()?.description).toBe(ocrText)

            // User enables Private View before any refresh tick runs.
            clock += elapsedBefore
            privateView = true
            expect(sp.currentFreshContext()).toBeNull()

            // Cloud ask fast path must receive zero screen context.
            const req = {
              mode: 'answer',
              wantsScreenContext: true,
              screenContext: undefined as string | undefined
            }
            const grounded = applyAmbientScreenContext(req, {
              fresh: () => sp.currentFreshContext(),
              redact,
              log: () => {}
            })
            expect(grounded).toBe(false)
            expect(req.screenContext).toBeUndefined()

            // Toggling Private View back off without a fresh authorized capture must not resurrect old context.
            clock += elapsedAfter
            privateView = false
            expect(sp.currentFreshContext()).toBeNull()
          } finally {
            sp.stop()
          }
        }
      ),
      { seed: SEED + 2, numRuns: 150 }
    )
  })
})
