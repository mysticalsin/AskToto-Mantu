import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, DUST_BASE_AGENT_ID, type Settings } from '@shared/ipc'

/**
 * Behavioral coverage for buildPublicSettings — the snapshot that drives Settings CTAs, screen-ask /
 * capture prewarm (visionAvailable), and whether the UI demands an API key (providerReady /
 * localFallbackReady). Contract tests already inspect the source; these call the function with fixtures.
 */
const mocks = vi.hoisted(() => ({
  settings: { ...({} as Settings) },
  keys: new Set<string>(),
  allowed: null as string[] | null,
  funded: [] as string[],
  localReady: false,
  unhealthy: [] as { provider: 'openai'; error: string; since: number; reason: 'auth'; until: number }[]
}))

const electron = vi.hoisted(() => ({ app: { getVersion: () => '0.0.test' } }))

vi.mock('electron', () => electron)
vi.mock('./store', () => ({
  getSettings: () => mocks.settings,
  getLockedKeys: () => [],
  getAllowedProviders: () => mocks.allowed,
  getEnvKeyProviders: () => [],
  hasApiKey: (provider: string) => mocks.keys.has(provider),
  hasKeysMap: () => {
    const keys: Record<string, boolean> = { soniox: false }
    for (const id of mocks.keys) keys[id] = true
    return keys
  },
  dustSelectedAgentVision: () => true,
  getAdminLocalSpeechPackPolicy: () => null
}))
vi.mock('./secrets', () => ({
  encryptionView: () => ({ hasEncryption: true, masterKeyInKeychain: false })
}))
vi.mock('./llm/provider-health', () => ({
  unhealthyProviders: () => mocks.unhealthy
}))
vi.mock('./llm/local-routing', () => ({
  localBaseReady: () => mocks.localReady,
  resolveRoutingMode: (s: { routingMode?: Settings['routingMode'] }) => s.routingMode ?? 'auto'
}))
vi.mock('./operator-ingest', () => ({
  operatorFundedProviders: () => mocks.funded
}))
vi.mock('./operator-enrollment-runtime', () => ({
  operatorReportingSnapshot: () => ({ status: 'off-by-policy', origin: null, state: 'unenrolled' })
}))
vi.mock('./operator-seat', () => ({
  operatorManaged: () => false
}))
vi.mock('./model-policy-client', () => ({
  modelPolicyCapabilitiesForSettings: () => ({}),
  narrowAllowedForCapability: (_settings: Settings, allowed: string[] | null) => allowed,
  resolveLocalSpeechPackPolicy: () => 'offered'
}))
vi.mock('./transcripts', () => ({
  resolveMeetingsFolder: () => '/tmp/metis-test-meetings'
}))
vi.mock('./embedded-cloudflare-key', () => ({
  embeddedCloudflareKeyAvailable: () => false
}))

import { buildPublicSettings } from './public-settings'

function fixture(patch: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    providerModels: { ...DEFAULT_SETTINGS.providerModels, ...patch.providerModels },
    localLlm: {
      ...DEFAULT_SETTINGS.localLlm,
      ...patch.localLlm,
      useFor: { ...DEFAULT_SETTINGS.localLlm.useFor, ...patch.localLlm?.useFor }
    },
    cliConnected: { ...DEFAULT_SETTINGS.cliConnected, ...patch.cliConnected }
  }
}

function deps(
  overrides: Partial<Parameters<typeof buildPublicSettings>[0]> = {}
): Parameters<typeof buildPublicSettings>[0] {
  return {
    loginItemOpenAtLogin: () => false,
    contentProtectionOn: () => true,
    privateViewOn: () => false,
    lastFailover: null,
    screenCanRun: () => false,
    localRuntimeRunning: () => false,
    localRuntimeState: () => 'stopped',
    ...overrides
  }
}

function snapshot(patch: Partial<Settings> = {}, depOverrides?: Partial<Parameters<typeof buildPublicSettings>[0]>) {
  mocks.settings = fixture(patch)
  return buildPublicSettings(deps(depOverrides))
}

beforeEach(() => {
  mocks.settings = fixture()
  mocks.keys = new Set()
  mocks.allowed = null
  mocks.funded = []
  mocks.localReady = false
  mocks.unhealthy = []
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('buildPublicSettings Cloudflare readiness (MQA-214)', () => {
  it.each([
    '',
    'http://worker.example/path',
    'worker.example/path'
  ])('key without https Worker URL is not providerReady when no other route exists (%s)', (cloudflareBaseUrl) => {
    mocks.keys = new Set(['cloudflare'])
    const pub = snapshot({ provider: 'cloudflare', cloudflareBaseUrl })
    expect(pub.providerReady).toBe(false)
  })

  it('MQA-214: empty Worker URL does not advertise vision (no screen capture for an unsendable request)', () => {
    mocks.keys = new Set(['cloudflare'])
    const pub = snapshot({ provider: 'cloudflare', cloudflareBaseUrl: '' })
    expect(pub.visionAvailable).toBe(false)
  })

  it('MQA-214: empty Worker URL still hides visionAvailable when operator funding keeps providerReady', () => {
    // nextAskRoute({ fundedProviders: ['cloudflare'] }) returns operator-tier, so providerReady is true
    // even though the user-supplied Worker URL is missing. visionAvailable keeps the reachability gate
    // (`!!providerBaseUrl`) so capture prewarm does not light up for an unsendable request.
    mocks.keys = new Set(['cloudflare'])
    mocks.funded = ['cloudflare']
    const pub = snapshot({ provider: 'cloudflare', cloudflareBaseUrl: '' })
    expect(pub.providerReady).toBe(true)
    expect(pub.visionAvailable).toBe(false)
  })

  it('key plus https Worker URL advertises Cloudflare vision', () => {
    mocks.keys = new Set(['cloudflare'])
    const pub = snapshot({ provider: 'cloudflare', cloudflareBaseUrl: 'https://worker.example/path' })
    expect(pub.providerReady).toBe(true)
    expect(pub.visionAvailable).toBe(true)
    expect(pub.visionReady).toBe(true)
  })
})

describe('buildPublicSettings org allowlist', () => {
  it('active provider excluded from the allowlist is not providerReady', () => {
    mocks.keys = new Set(['cloudflare'])
    mocks.allowed = ['openai']
    const pub = snapshot({ provider: 'cloudflare', cloudflareBaseUrl: 'https://worker.example/path' })
    expect(pub.providerReady).toBe(false)
    expect(pub.allowedProviders).toEqual(['openai'])
  })
})

describe('buildPublicSettings local fallback and routingMode', () => {
  it('MQA-242: local fallback ready does not demand an API key and still counts as vision-ready', () => {
    mocks.localReady = true
    const pub = snapshot({
      provider: 'cloudflare',
      cloudflareBaseUrl: '',
      localLlm: { ...DEFAULT_SETTINGS.localLlm, enabled: true, fallback: true }
    })
    expect(pub.localReady).toBe(true)
    expect(pub.localFallbackReady).toBe(true)
    expect(pub.localVisionReady).toBe(false)
    expect(pub.providerReady).toBe(false)
    expect(pub.hasApiKey).toBe(false)
    expect(pub.visionReady).toBe(true)
    expect(pub.visionAvailable).toBe(true)
  })

  it("routingMode: 'local' marks every in-scope local task ready without useFor toggles", () => {
    mocks.localReady = true
    const pub = snapshot({
      routingMode: 'local',
      localLlm: {
        ...DEFAULT_SETTINGS.localLlm,
        enabled: true,
        fallback: false,
        useFor: { suggest: false, summary: false, vision: false }
      }
    })
    expect(pub.localReady).toBe(true)
    expect(pub.localSuggestReady).toBe(true)
    expect(pub.localSummaryReady).toBe(true)
    expect(pub.localVisionReady).toBe(true)
    expect(pub.localFallbackReady).toBe(false)
  })
})

describe('buildPublicSettings Dust and custom setup gates', () => {
  it('Dust without a workspace is not ready', () => {
    mocks.keys = new Set(['dust'])
    const pub = snapshot({
      provider: 'dust',
      dustWorkspaceId: '',
      providerModels: { dust: DUST_BASE_AGENT_ID }
    })
    expect(pub.providerReady).toBe(false)
  })

  it('Dust without a selected agent is not ready', () => {
    mocks.keys = new Set(['dust'])
    const pub = snapshot({
      provider: 'dust',
      dustWorkspaceId: 'ws_test',
      providerModels: { dust: '' }
    })
    expect(pub.providerReady).toBe(false)
  })

  it('Dust with workspace and selected agent is ready', () => {
    mocks.keys = new Set(['dust'])
    const pub = snapshot({
      provider: 'dust',
      dustWorkspaceId: 'ws_test',
      providerModels: { dust: DUST_BASE_AGENT_ID }
    })
    expect(pub.providerReady).toBe(true)
  })

  it('custom without an https URL is not ready', () => {
    mocks.keys = new Set(['custom'])
    const pub = snapshot({
      provider: 'custom',
      customBaseUrl: 'http://127.0.0.1:8080/v1',
      providerModels: { custom: 'gpt-test' }
    })
    expect(pub.providerReady).toBe(false)
  })

  it('custom with an https URL and model is ready', () => {
    mocks.keys = new Set(['custom'])
    const pub = snapshot({
      provider: 'custom',
      customBaseUrl: 'https://llm.example/v1',
      providerModels: { custom: 'gpt-test' }
    })
    expect(pub.providerReady).toBe(true)
  })
})

describe('buildPublicSettings applied privacy flags and health', () => {
  it('contentProtection and privateView echo deps, not stored settings', () => {
    const pub = snapshot(
      { contentProtection: true, privateView: false },
      { contentProtectionOn: () => false, privateViewOn: () => true }
    )
    expect(pub.contentProtection).toBe(false)
    expect(pub.privateView).toBe(true)
  })

  it('unhealthyProviders comes from the health module', () => {
    mocks.unhealthy = [{ provider: 'openai', error: '401 unauthorized', since: 1, reason: 'auth', until: 2 }]
    expect(snapshot().unhealthyProviders).toEqual(mocks.unhealthy)
  })
})
