import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app, safeStorage } from 'electron'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { REMOVED_PROVIDER_NOTICE, currentRemovedProviderNotice } from '@shared/provider-key-detect'
import {
  MODEL_POLICY_CAPABILITIES,
  effectiveLocalSpeechPackPolicy,
  emptyModelPolicyEntry,
  type ModelPolicyDocument
} from '@shared/model-policy'
import { readModuleSource } from '../test-helpers/module-source'
import {
  getSettings,
  setSettings,
  recordMeetingSummarized,
  getApiKey,
  setApiKey,
  listDustAgents,
  testApiKey,
  getAllowedProviders,
  getAdminLocalSpeechPackPolicy,
  getLockedKeys,
  configureFreshLeanSpeechDefaults,
  readSettingsAtAuthorityBoundary,
  getSpeechPackSelectionIdentity,
  getSpeechPackPolicyIdentity,
  resetAsrHardwarePreferenceForTests,
  resetSettingsCacheForTests,
  resetAdminManagedCacheForTests,
  adminManagedContent,
  managedPolicyAuthority
} from './store'
import { decryptSecret } from './secrets'
import * as winSecurity from './win-security'
import {
  getPublishedSettingsObservation,
  observeSettingsSnapshot,
  getSettingsObservationEpoch
} from './settings-observation'

const hardware = vi.hoisted(() => ({ totalmem: vi.fn(() => 16 * 1024 ** 3) }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, totalmem: hardware.totalmem }
})

vi.mock('electron')

// Mimics the real @dust-tt/client 1.2.6 shape: getAgentConfigurations returns a Result
// (isErr()/isOk()) whose .value is a direct ARRAY of agent objects — no wrapping envelope.
// DustAPI must be a real class (not vi.fn().mockImplementation(arrowFn)) — store.ts calls
// `new DustAPI(...)`, and arrow functions cannot be used as constructors.
const getAgentConfigurations = vi.fn()
vi.mock('@dust-tt/client', () => {
  class DustAPI {
    getAgentConfigurations(...args: unknown[]): unknown {
      return getAgentConfigurations(...args)
    }
  }
  return { DustAPI }
})

// testApiKey's OpenAI-shaped path, so the catch block that renders the Test button's message can be
// driven with a real upstream failure. Class, not an arrow: store.ts calls `new OpenAI(...)`.
const chatCompletionsCreate = vi.fn()
vi.mock('openai', () => {
  class OpenAI {
    chat = { completions: { create: (...args: unknown[]): unknown => chatCompletionsCreate(...args) } }
  }
  return { default: OpenAI }
})

// Mirror store.ts at-rest encryption so tests can read what was persisted. Two markers exist: V1 =
// safeStorage (prod), V2 = AES-GCM file backend (dev / unpackaged — what these tests run under).
const ENC_V1 = Buffer.from('ATKENC1\n')
const ENC_V2 = Buffer.from('ATKENC2\n')
// The version stamp (settingsSchemaVersion) rides along on every save; these suites pin the settings keys, and
// settings-migration.store.test.ts pins the stamp itself.
function readPersisted(path: string): Record<string, unknown> {
  const { settingsSchemaVersion: _stamp, ...settings } = readPersistedRaw(path)
  return settings
}
function readPersistedRaw(path: string): Record<string, unknown> {
  const buf = readFileSync(path)
  if (buf.subarray(0, ENC_V2.length).equals(ENC_V2)) {
    return JSON.parse(decryptSecret(buf.subarray(ENC_V2.length)))
  }
  if (buf.subarray(0, ENC_V1.length).equals(ENC_V1)) {
    return JSON.parse(safeStorage.decryptString(buf.subarray(ENC_V1.length)))
  }
  return JSON.parse(buf.toString('utf8'))
}

const mockAppGetPath = app.getPath as ReturnType<typeof vi.fn>
const NOW = 1_725_000_000_000

function verifiedLeanPackage() {
  return {
    status: 'verified' as const,
    profile: 'lean' as const,
    inventory: {
      schema: 1 as const,
      profile: 'lean' as const,
      platform: 'darwin' as const,
      arch: 'arm64' as const,
      appVersion: '2.0.0',
      electronVersion: '43.0.0',
      sourceCommit: 'a'.repeat(40),
      coreFiles: [{ path: 'speech-pack-profile.json', bytes: 27, sha256: 'b'.repeat(64) }],
      identity: 'c'.repeat(64)
    }
  }
}

function operatorPolicy(localSpeechPack: ModelPolicyDocument['localSpeechPack']): ModelPolicyDocument {
  const capabilities = Object.fromEntries(
    MODEL_POLICY_CAPABILITIES.map((capability) => [capability, emptyModelPolicyEntry('openai', 'gpt-5')])
  ) as ModelPolicyDocument['capabilities']
  return { version: NOW, updatedAt: NOW, updatedBy: 'owner@example.test', localSpeechPack, capabilities }
}

describe('store', () => {
  let userData: string

  it('a settings mtime lease hides an external write and setSettings stays live', async () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ temperature: 0.1 }), 'utf8')
    resetSettingsCacheForTests()
    expect(getSettings().temperature).toBe(0.1)
    const store = (await import('./store')) as {
      leaseSettingsMtimes?: (ttlMs: number) => void
      releaseSettingsMtimeLease?: () => void
    }
    expect(typeof store.leaseSettingsMtimes).toBe('function')
    expect(typeof store.releaseSettingsMtimeLease).toBe('function')
    store.leaseSettingsMtimes!(60_000)
    expect(getSettings().temperature).toBe(0.1)
    const settingsFile = join(userData, 'settings.json')
    writeFileSync(settingsFile, JSON.stringify({ temperature: 0.8 }), 'utf8')
    const bumped = new Date(Date.now() + 10_000)
    utimesSync(settingsFile, bumped, bumped)
    expect(getSettings().temperature).toBe(0.1)
    setSettings({ temperature: 0.2 })
    expect(getSettings().temperature).toBe(0.2)
    store.releaseSettingsMtimeLease!()
    expect(getSettings().temperature).toBe(0.2)
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true, temperature: 0.2 }), 'utf8')
    resetSettingsCacheForTests()
    store.leaseSettingsMtimes!(60_000)
    getSettings()
    writeFileSync(settingsFile, JSON.stringify({ onboardingDone: false, temperature: 0.2 }), 'utf8')
    const bumpedAgain = new Date(Date.now() + 20_000)
    utimesSync(settingsFile, bumpedAgain, bumpedAgain)
    expect(getSettings().onboardingDone).toBe(true)
    store.releaseSettingsMtimeLease!()
    expect(getSettings().onboardingDone).toBe(false)
  })

  it('publishes actual settings cache hits and closes an unreadable profile observation', () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true }), 'utf8')
    const observed = vi.fn()
    const unsubscribe = observeSettingsSnapshot(observed)
    try {
      const first = getSettings()
      const epoch = getSettingsObservationEpoch()
      getSettings()
      expect(observed.mock.lastCall?.[0]).toEqual({ settings: first, readable: true, epoch })
      expect(getSettingsObservationEpoch()).toBe(epoch)
      rmSync(join(userData, 'settings.json'))
      mkdirSync(join(userData, 'settings.json'))
      resetSettingsCacheForTests()
      getSettings()
      expect(observed.mock.lastCall?.[0].readable).toBe(false)
      expect(getSettingsObservationEpoch()).toBeGreaterThan(epoch)
    } finally {
      unsubscribe()
    }
  })

  it('a fresh lean profile listens on the device: no cloud route is derived, and Parakeet is the engine', async () => {
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    const fresh = getSettings()
    expect(fresh.brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)
    expect(fresh.brokerSpeech.transport).not.toBe('broker-v1')
    expect(fresh.asrEngine).toBe('parakeet')

    const saved = setSettings({ temperature: 0.42 })
    expect(saved.brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)
    expect(readPersisted(join(userData, 'settings.json'))).not.toHaveProperty('brokerSpeech')

    resetSettingsCacheForTests()
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)
  })

  it('does not derive the fresh lean route for a pre-existing or malformed managed profile', async () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ temperature: 0.42 }), 'utf8')
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)

    rmSync(join(userData, 'settings.json'))
    writeFileSync(join(userData, 'secret-key.bin'), 'existing-profile-key', 'utf8')
    resetSettingsCacheForTests()
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)

    rmSync(join(userData, 'secret-key.bin'))
    writeFileSync(join(userData, 'managed-config.json'), '{broken', 'utf8')
    resetSettingsCacheForTests()
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)
    expect(getPublishedSettingsObservation()?.readable).toBe(false)

    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ locked: null, lockedKeys: [] }), 'utf8')
    resetSettingsCacheForTests()
    getSettings()
    expect(getPublishedSettingsObservation()?.readable).toBe(false)
  })

  it('does not derive a fresh lean route when a recovered settings profile exists', async () => {
    writeFileSync(join(userData, 'settings.json.recovered'), 'unreadable profile', 'utf8')
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)
  })

  it('uses a strict authority boundary for managed settings and keeps unreadability through cache hits', async () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true }), 'utf8')
    mkdirSync(join(userData, 'managed-config.json'))

    const authority = await readSettingsAtAuthorityBoundary()
    expect(authority.readable).toBe(false)
    expect(getPublishedSettingsObservation()?.readable).toBe(false)
    expect(getSettings().onboardingDone).toBe(true)
    expect(getPublishedSettingsObservation()?.readable).toBe(false)
  })

  it('keeps an invalid admin snapshot unreadable when its path is absent at the later legacy read', async () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true }), 'utf8')
    const reader = vi
      .spyOn(winSecurity, 'readManagedPolicyAuthorityFile')
      .mockImplementation(async (_path, _max, admin) => (admin ? { status: 'invalid' } : { status: 'absent' }))
    try {
      const authority = await readSettingsAtAuthorityBoundary()
      expect(reader).toHaveBeenCalled()
      expect(authority.readable).toBe(false)
      expect(getPublishedSettingsObservation()?.readable).toBe(false)
    } finally {
      reader.mockRestore()
    }
  })

  describe('admin policy read distinguishes no admin file from a bad one (G63-3)', () => {
    // Exactly what the custom MCP bootstrap reads: content, then whether the admin source is trustworthy.
    const adminPolicyRead = () => ({
      content: adminManagedContent(),
      unusable: !managedPolicyAuthority.adminUsable
    })
    const useAdminPath = (path: string) => {
      resetAdminManagedCacheForTests()
      const pathSpy = vi.spyOn(winSecurity, 'adminManagedConfigPath').mockReturnValue(path)
      // The real reader resolves its own default path internally, so point it at the same file.
      const readSpy = vi.spyOn(winSecurity, 'readTrustedAdminManaged').mockImplementation(() => {
        try {
          return readFileSync(path, 'utf8')
        } catch {
          return null
        }
      })
      return {
        mockRestore: () => {
          pathSpy.mockRestore()
          readSpy.mockRestore()
        }
      }
    }

    it('absent file: no content, but usable (nothing to enforce)', () => {
      const spy = useAdminPath(join(userData, 'no-such-admin-config.json'))
      try {
        expect(adminPolicyRead()).toEqual({ content: null, unusable: false })
      } finally {
        spy.mockRestore()
      }
    })

    it('present and readable file: its content, usable', () => {
      const path = join(userData, 'admin-config.json')
      writeFileSync(path, JSON.stringify({ customMcp: { allow: false } }), 'utf8')
      const spy = useAdminPath(path)
      try {
        expect(adminPolicyRead()).toEqual({
          content: JSON.stringify({ customMcp: { allow: false } }),
          unusable: false
        })
      } finally {
        spy.mockRestore()
      }
    })

    it('present but unreadable file: no content AND unusable, so a consumer must not default-allow', () => {
      const path = join(userData, 'admin-config-dir')
      mkdirSync(path)
      const spy = useAdminPath(path)
      try {
        expect(adminPolicyRead()).toEqual({ content: null, unusable: true })
      } finally {
        spy.mockRestore()
        resetAdminManagedCacheForTests()
      }
    })
  })

  it('treats a known profile marker directory as an existing profile', async () => {
    mkdirSync(join(userData, 'auth-session.bin'))
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual(DEFAULT_SETTINGS.brokerSpeech)
  })

  it('preserves an explicit broker route on a fresh lean profile', async () => {
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({ brokerSpeech: { transport: 'broker-v1', engine: 'cloudflare-nova3' } }),
      'utf8'
    )
    await configureFreshLeanSpeechDefaults('lean', verifiedLeanPackage())
    expect(getSettings().brokerSpeech).toEqual({ transport: 'broker-v1', engine: 'cloudflare-nova3' })
  })

  it('advances the opaque speech selection identity on accepted selection changes, including a return', () => {
    const before = getSpeechPackSelectionIdentity()
    const alternate = getSettings().asrEngine === 'whisper' ? 'parakeet' : 'whisper'
    setSettings({ asrEngine: alternate })
    const changed = getSpeechPackSelectionIdentity()
    setSettings({ asrEngine: getSettings().asrEngine === 'whisper' ? 'parakeet' : 'whisper' })
    const returned = getSpeechPackSelectionIdentity()
    expect(changed).not.toBe(before)
    expect(returned).not.toBe(changed)
  })

  it('advances speech policy identity when Operator configuration is added and removed', () => {
    const before = getSpeechPackPolicyIdentity()
    setSettings({ operatorUrl: 'https://operator.example.test' })
    const configured = getSpeechPackPolicyIdentity()
    setSettings({ operatorUrl: '' })
    const returned = getSpeechPackPolicyIdentity()
    expect(configured).not.toBe(before)
    expect(returned).not.toBe(configured)
  })

  beforeEach(() => {
    hardware.totalmem.mockReset().mockReturnValue(16 * 1024 ** 3)
    resetAsrHardwarePreferenceForTests()
    resetSettingsCacheForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-store-test-'))
    // store.ts's getApiKey() short-circuits on the provider's env var BEFORE it ever touches the
    // profile on disk (`const env = process.env[ENV_VAR[provider]]; if (env) return env`). That is
    // intended product behaviour, but it makes these tests read the developer's ambient shell instead
    // of the isolated temp profile: a machine exporting a real KIMI_API_KEY / OPENAI_API_KEY / … fails
    // the key assertions AND makes Vitest print that live credential in the diff. Clear every provider
    // key var so this suite only ever observes what it wrote itself. Every name in store.ts's ENV_VAR
    // map ends in `_API_KEY` EXCEPT Cloudflare's METIS_PROXY_KEY (that credential is the operator's
    // Worker secret, not a provider API key, and is named for what it actually is) — so that one is
    // listed explicitly, exactly as this comment has always instructed. Any further provider whose env
    // var breaks the convention goes in the same list.
    const EXPLICIT_NON_API_KEY_VARS = new Set(['METIS_PROXY_KEY'])
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY') || EXPLICIT_NON_API_KEY_VARS.has(name)) vi.stubEnv(name, undefined)
    }
    mockAppGetPath.mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    getAgentConfigurations.mockReset()
    chatCompletionsCreate.mockReset()
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('rejects explicit malformed broker writes before changing persisted settings', () => {
    setSettings({ askFollowUpMemory: true })
    const path = join(userData, 'settings.json')
    const before = readFileSync(path)
    for (const brokerSpeech of [
      undefined,
      null,
      { transport: 'broker-v1', engine: 'soniox' },
      { transport: 'refused', engine: 'unconfigured', reason: 'INVALID_PROFILE' }
    ]) {
      expect(() => setSettings({ askFollowUpMemory: false, brokerSpeech } as never)).toThrow('INVALID_PROFILE')
      expect(readFileSync(path)).toEqual(before)
      expect(getSettings().askFollowUpMemory).toBe(true)
    }
  })

  it('keeps a bounded broker refusal through fallback and unrelated saves', () => {
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        provider: 'custom',
        customBaseUrl: 'http://unsafe.example.test',
        brokerSpeech: { transport: 'broker-v1', engine: 'soniox', arbitrary: 'x'.repeat(8192) }
      })
    )
    const refusal = { transport: 'refused', engine: 'unconfigured', reason: 'INVALID_PROFILE' }
    expect(getSettings().brokerSpeech).toEqual(refusal)
    setSettings({ askFollowUpMemory: true })
    expect(readPersisted(join(userData, 'settings.json')).brokerSpeech).toEqual(refusal)
    expect(getSettings().brokerSpeech).toEqual(refusal)
  })

  it('keeps a managed locked broker refusal authoritative over valid user selection', () => {
    writeFileSync(
      join(userData, 'managed-config.json'),
      JSON.stringify({
        brokerSpeech: { transport: 'broker-v1', engine: 'unknown' },
        lockedKeys: ['brokerSpeech']
      })
    )
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' }
      })
    )
    expect(getSettings().brokerSpeech).toEqual({
      transport: 'refused',
      engine: 'unconfigured',
      reason: 'INVALID_PROFILE'
    })
  })

  it('recordMeetingSummarized bumps the durable time-saved counters once per meeting', () => {
    expect(getSettings().usageStats).toEqual({ meetingsSummarized: 0, conversationMinutes: 0, firstMeetingAt: 0 })

    recordMeetingSummarized(42)
    let u = getSettings().usageStats
    expect(u.meetingsSummarized).toBe(1)
    expect(u.conversationMinutes).toBe(42)
    expect(u.firstMeetingAt).toBeGreaterThan(0)
    const firstAt = u.firstMeetingAt

    recordMeetingSummarized(18)
    u = getSettings().usageStats
    expect(u.meetingsSummarized).toBe(2)
    expect(u.conversationMinutes).toBe(60)
    expect(u.firstMeetingAt).toBe(firstAt) // set once, never moved by a later meeting

    // A zero/garbage duration still counts the meeting but adds no minutes (never poisons the total).
    recordMeetingSummarized(NaN as unknown as number)
    u = getSettings().usageStats
    expect(u.meetingsSummarized).toBe(3)
    expect(u.conversationMinutes).toBe(60)
  })

  it('heals a persisted provider-retired model id on read, without needing a settings save (MQA-001)', () => {
    // A user who once picked 'deepseek-chat' has it in providerModels forever — and that override beats
    // every registry default in resolveModelTier. DeepSeek retired the id on 2026-07-24, so without this
    // migration every request 400s and reads to the user as "my API key stopped working" (MQA tracked).
    setSettings({
      provider: 'deepseek',
      providerModels: { deepseek: 'deepseek-chat' },
      providerModelsThinking: { deepseek: 'deepseek-reasoner' }
    })

    const healed = getSettings()
    expect(healed.providerModels.deepseek).toBe('deepseek-v4-flash')
    expect(healed.providerModelsThinking.deepseek).toBe('deepseek-v4-flash')
  })

  it('leaves a live model id and an unrelated provider override untouched', () => {
    setSettings({ providerModels: { deepseek: 'deepseek-v4-pro', anthropic: 'claude-opus-4-8' } })

    const s = getSettings()
    expect(s.providerModels.deepseek).toBe('deepseek-v4-pro')
    expect(s.providerModels.anthropic).toBe('claude-opus-4-8')
  })

  it('layers defaults, managed config, and user overrides', () => {
    // Managed defaults live in userData/managed-config.json for this test.
    const managed = join(userData, 'managed-config.json')
    writeFileSync(managed, JSON.stringify({ temperature: 0.1, suggestEverySec: 30, _ignored: 'secret' }), 'utf8')

    const settingsPath = join(userData, 'settings.json')
    writeFileSync(settingsPath, JSON.stringify({ provider: 'openai', temperature: 0.9 }), 'utf8')

    const s = getSettings()
    expect(s.provider).toBe('openai') // user wins
    expect(s.temperature).toBe(0.9) // user wins over managed
    expect(s.suggestEverySec).toBe(30) // managed wins over default
    expect(s.contentProtection).toBe(false) // untouched default: visible in a screen share
  })

  it('reads localSpeechPack as a raw MDM policy key, not a user setting', () => {
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ localSpeechPack: 'blocked' }), 'utf8')
    expect(getAdminLocalSpeechPackPolicy()).toBe('blocked')
    expect(getSettings()).not.toHaveProperty('localSpeechPack')
  })

  it('ignores invalid localSpeechPack values in managed config', () => {
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ localSpeechPack: 'force-download' }), 'utf8')
    expect(getAdminLocalSpeechPackPolicy()).toBeNull()
  })

  it('does not default localSpeechPack from unrelated managed config keys', () => {
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: ['openai'] }), 'utf8')
    expect(getAdminLocalSpeechPackPolicy()).toBeNull()
  })

  it('keeps an Operator-required localSpeechPack policy when managed config omits the key', () => {
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: ['openai'] }), 'utf8')
    expect(effectiveLocalSpeechPackPolicy(operatorPolicy('required'), getAdminLocalSpeechPackPolicy())).toBe('required')
  })

  it('drops locked keys when setSettings is called', () => {
    const managed = join(userData, 'managed-config.json')
    writeFileSync(managed, JSON.stringify({ temperature: 0.2, locked: ['temperature', 'providerModels'] }), 'utf8')

    const result = setSettings({ temperature: 0.99, provider: 'openai', autoSuggest: false })

    // Locked keys keep their previous / managed values. providerModels has no managed override here, so
    // it falls back to its DEFAULT_SETTINGS value — the hard-locked base Dust agent (DUST_BASE_AGENT_ID),
    // not an empty map.
    expect(result.temperature).toBe(0.2)
    expect(result.providerModels).toEqual({ dust: 'vJxYHvTRBT' })
    // Unlocked keys are persisted.
    expect(result.provider).toBe('openai')
    expect(result.autoSuggest).toBe(false)

    // Ensure the persisted user file does not contain locked keys.
    const raw = readPersisted(join(userData, 'settings.json'))
    expect(raw.temperature).toBeUndefined()
    expect(raw.providerModels).toBeUndefined()
    expect(raw.provider).toBe('openai')
    expect(raw.autoSuggest).toBe(false)
  })

  it('encrypts sensitive user data at rest (context docs + profile not plaintext)', () => {
    // The default electron mock "encrypt" only prefixes a tag (plaintext stays visible). Use a real
    // base64 round-trip here so "not plaintext" is a meaningful assertion.
    vi.spyOn(safeStorage, 'encryptString').mockImplementation((v: string) =>
      Buffer.from('B64:' + Buffer.from(v, 'utf8').toString('base64'))
    )
    vi.spyOn(safeStorage, 'decryptString').mockImplementation((b: Buffer) => {
      const s = b.toString('utf8')
      return s.startsWith('B64:') ? Buffer.from(s.slice(4), 'base64').toString('utf8') : s
    })
    setSettings({
      contextDocs: { general: [{ name: 'resume.txt', text: 'SECRET-RESUME-CONTENT-12345' }] },
      profile: { name: 'Tony', role: '', company: '', resume: 'CONFIDENTIAL-RESUME', jobDescription: '', notes: '' }
    })
    const bytes = readFileSync(join(userData, 'settings.json'))
    // An encryption marker (V1 safeStorage or V2 AES) is present and the secret text is NOT plaintext.
    const encrypted = bytes.subarray(0, ENC_V1.length).equals(ENC_V1) || bytes.subarray(0, ENC_V2.length).equals(ENC_V2)
    expect(encrypted).toBe(true)
    expect(bytes.toString('utf8')).not.toContain('SECRET-RESUME-CONTENT-12345')
    expect(bytes.toString('utf8')).not.toContain('CONFIDENTIAL-RESUME')
    // But it round-trips through getSettings.
    const s = getSettings()
    expect(s.contextDocs.general[0].text).toBe('SECRET-RESUME-CONTENT-12345')
    expect(s.profile.resume).toBe('CONFIDENTIAL-RESUME')
  })

  it('still reads legacy plaintext settings.json (migration path)', () => {
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ provider: 'openai', temperature: 0.7 }), 'utf8')
    expect(getSettings().provider).toBe('openai')
    expect(getSettings().temperature).toBe(0.7)
  })

  it('migrates a legacy plaintext API key to encrypted-at-rest on first read', () => {
    // A pre-existing `plain:`-prefixed key file (from an older build) must (a) still return the key
    // and (b) be re-encrypted on disk so it never lingers as plaintext. Idempotent thereafter.
    // Use a real base64 round-trip (like the context-docs test) so "not plaintext" is meaningful.
    vi.spyOn(safeStorage, 'encryptString').mockImplementation((v: string) =>
      Buffer.from('B64:' + Buffer.from(v, 'utf8').toString('base64'))
    )
    vi.spyOn(safeStorage, 'decryptString').mockImplementation((b: Buffer) => {
      const s = b.toString('utf8')
      return s.startsWith('B64:') ? Buffer.from(s.slice(4), 'base64').toString('utf8') : s
    })
    const prev = process.env.OPENAI_API_KEY
    delete process.env.OPENAI_API_KEY
    try {
      const keyFile = join(userData, 'key-openai.bin')
      writeFileSync(keyFile, Buffer.from('plain:sk-legacy-0001'))

      // First read returns the plaintext...
      expect(getApiKey('openai')).toBe('sk-legacy-0001')
      // ...and the file on disk is no longer the legacy plaintext marker, nor readable plaintext.
      const after = readFileSync(keyFile)
      expect(after.subarray(0, 6).toString('utf8')).not.toBe('plain:')
      expect(after.toString('utf8')).not.toContain('sk-legacy-0001')
      // Subsequent reads still return the same key (now via the decrypt path) — idempotent.
      expect(getApiKey('openai')).toBe('sk-legacy-0001')
    } finally {
      if (prev === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = prev
    }
  })

  it('encryptTranscripts defaults to true for an existing install that never touched the toggle', () => {
    // settings.json is a SPARSE overlay of only explicitly-changed keys (see readUserRaw's docstring) —
    // it is never pre-populated with a full snapshot of defaults. So an existing install that never
    // touched this toggle has no `encryptTranscripts` key on disk at all, and correctly inherits
    // whatever DEFAULT_SETTINGS says today — no migration needed. This test is the receipt for that
    // claim: it simulates a pre-existing settings.json (written before this field existed) and confirms
    // the new safer default (true) applies automatically.
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ provider: 'openai' }), 'utf8')
    expect(getSettings().encryptTranscripts).toBe(true)
  })

  it('keeps a completed legacy install that never chose an ASR engine on Parakeet', () => {
    const settingsFile = join(userData, 'settings.json')
    const legacyProfile = JSON.stringify({ provider: 'openai', onboardingDone: true })
    writeFileSync(settingsFile, legacyProfile, 'utf8')

    expect(getSettings().asrEngine).toBe('parakeet')
    expect(readFileSync(settingsFile, 'utf8')).toBe(legacyProfile)
  })

  it('keeps a historically completed sparse profile on Parakeet across onboarding replay', () => {
    const settingsFile = join(userData, 'settings.json')
    writeFileSync(settingsFile, JSON.stringify({ onboardingDone: true, onboardingDoneAt: 123 }), 'utf8')

    expect(getSettings().asrEngine).toBe('parakeet')
    expect(setSettings({ onboardingDone: false }).asrEngine).toBe('parakeet')
    expect(readPersisted(settingsFile)).toEqual({ onboardingDone: false, onboardingDoneAt: 123 })
    expect(setSettings({ onboardingDone: true }).asrEngine).toBe('parakeet')
    expect(readPersisted(settingsFile)).toEqual({ onboardingDone: true, onboardingDoneAt: 123 })
  })

  describe('RAM-aware fresh ASR default', () => {
    it('selects Parakeet for a fresh 16 GiB profile without writing settings and memoizes the hardware read', () => {
      const settingsFile = join(userData, 'settings.json')

      expect(getSettings().asrEngine).toBe('parakeet')
      expect(existsSync(settingsFile)).toBe(false)
      hardware.totalmem.mockReturnValue(4 * 1024 ** 3)
      resetSettingsCacheForTests()
      expect(getSettings().asrEngine).toBe('parakeet')
      expect(hardware.totalmem).toHaveBeenCalledTimes(1)
      expect(existsSync(settingsFile)).toBe(false)
    })

    it('selects Parakeet for a fresh 8 GiB profile', () => {
      hardware.totalmem.mockReturnValue(8 * 1024 ** 3)
      resetSettingsCacheForTests()

      expect(getSettings().asrEngine).toBe('parakeet')
      expect(existsSync(join(userData, 'settings.json'))).toBe(false)
    })

    it.each(['parakeet', 'whisper', 'apple'] as const)('keeps an explicit %s choice', (asrEngine) => {
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ asrEngine }), 'utf8')
      resetSettingsCacheForTests()

      expect(getSettings().asrEngine).toBe(asrEngine)
    })

    it('lets an unlocked user choice override a managed default', () => {
      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ asrEngine: 'apple' }), 'utf8')
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ asrEngine: 'whisper' }), 'utf8')

      expect(getSettings().asrEngine).toBe('whisper')
    })

    it('uses a managed default when the user has no choice and a locked managed value over a stored choice', () => {
      writeFileSync(
        join(userData, 'managed-config.json'),
        JSON.stringify({ asrEngine: 'apple', locked: ['asrEngine'] }),
        'utf8'
      )
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ asrEngine: 'whisper' }), 'utf8')

      expect(getSettings().asrEngine).toBe('apple')
    })

    it('never persists Whisper as a derived engine when a fresh high-RAM setup completes', () => {
      expect(getSettings().asrEngine).toBe('parakeet')
      expect(existsSync(join(userData, 'settings.json'))).toBe(false)

      const completed = setSettings({ onboardingDone: true, onboardingDoneAt: 123 })

      expect(completed.asrEngine).toBe('parakeet')
      expect(readPersisted(join(userData, 'settings.json'))).toEqual({ onboardingDone: true, onboardingDoneAt: 123 })
    })

    it('keeps a low-RAM completion sparse because Parakeet is already the completed-profile fallback', () => {
      hardware.totalmem.mockReturnValue(8 * 1024 ** 3)
      resetAsrHardwarePreferenceForTests()

      expect(setSettings({ onboardingDone: true }).asrEngine).toBe('parakeet')
      expect(readPersisted(join(userData, 'settings.json'))).toEqual({ onboardingDone: true })
    })

    it('does not persist a derived engine on unrelated writes while setup is incomplete', () => {
      const saved = setSettings({ temperature: 0.42 })

      expect(saved.asrEngine).toBe('parakeet')
      expect(readPersisted(join(userData, 'settings.json'))).toEqual({ temperature: 0.42 })
    })

    it('does not freeze a live managed default into the user layer when setup completes', () => {
      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ asrEngine: 'apple' }), 'utf8')

      expect(setSettings({ onboardingDone: true }).asrEngine).toBe('apple')
      expect(readPersisted(join(userData, 'settings.json'))).toEqual({ onboardingDone: true })
    })

    it('does not reclassify an already-completed managed profile as a fresh setup', () => {
      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ onboardingDone: true }), 'utf8')

      expect(getSettings().asrEngine).toBe('parakeet')
      expect(setSettings({ onboardingDone: true }).asrEngine).toBe('parakeet')
      expect(readPersisted(join(userData, 'settings.json'))).toEqual({ onboardingDone: true })
    })

    it('treats an unreadable existing settings path conservatively and refuses to rewrite it', () => {
      const settingsFile = join(userData, 'settings.json')
      mkdirSync(settingsFile)

      expect(getSettings().asrEngine).toBe('parakeet')
      expect(hardware.totalmem).not.toHaveBeenCalled()
      expect(() => setSettings({ onboardingDone: true })).toThrow(/can't read its existing settings file/)
      expect(existsSync(settingsFile)).toBe(true)
      expect(existsSync(`${settingsFile}.tmp`)).toBe(false)
    })

    it('does not treat an irrecoverably corrupt settings file as a fresh profile or overwrite it', () => {
      const settingsFile = join(userData, 'settings.json')
      const corrupt = Buffer.from('{ definitely not valid settings JSON')
      writeFileSync(settingsFile, corrupt)
      const originalMtime = statSync(settingsFile).mtime

      expect(getSettings().asrEngine).toBe('parakeet')
      expect(hardware.totalmem).not.toHaveBeenCalled()
      expect(() => setSettings({ onboardingDone: true })).toThrow(/can't read its existing settings file/)
      expect(readFileSync(settingsFile)).toEqual(corrupt)
      expect(readFileSync(`${settingsFile}.recovered`)).toEqual(corrupt)
      expect(existsSync(`${settingsFile}.tmp`)).toBe(false)

      // Preserve the cache key's mtime while repairing the live file. A fresh-shaped snapshot cached
      // from the corrupt read would hide this repair; an uncached fail-closed read observes it.
      writeFileSync(settingsFile, JSON.stringify({ provider: 'openai', onboardingDone: true }), 'utf8')
      utimesSync(settingsFile, originalMtime, originalMtime)
      expect(getSettings().provider).toBe('openai')
    })
  })

  it('respects an explicit prior opt-out of transcript encryption', () => {
    // A user who deliberately disabled encryption keeps that choice — flipping the DEFAULT must never
    // silently override an explicit user decision already persisted to disk.
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ encryptTranscripts: false }), 'utf8')
    expect(getSettings().encryptTranscripts).toBe(false)
  })

  it('ignores malformed keys in user overrides', () => {
    const settingsPath = join(userData, 'settings.json')
    writeFileSync(
      settingsPath,
      JSON.stringify({ temperature: 'hot', provider: 'anthropic', suggestEverySec: 10 }),
      'utf8'
    )

    const s = getSettings()
    // Malformed temperature is dropped; valid keys are kept.
    expect(s.temperature).toBe(DEFAULT_SETTINGS.temperature)
    expect(s.provider).toBe('anthropic')
    expect(s.suggestEverySec).toBe(10)
  })

  describe('settings.json.recovered (survive an unreadable settings.json)', () => {
    it('preserves an undecryptable V2 settings file to .recovered and falls back to defaults', () => {
      const settingsFile = join(userData, 'settings.json')
      // A well-formed V2 marker followed by bytes that are not a valid AES-GCM envelope for this
      // install's key — decryptSecret must throw, exactly like a corrupted file or a rotated key.
      const garbage = Buffer.concat([ENC_V2, Buffer.from('not-a-valid-aes-gcm-ciphertext')])
      writeFileSync(settingsFile, garbage)

      const s = getSettings()
      // Falls back to defaults rather than throwing or bricking the app.
      expect(s.provider).toBe(DEFAULT_SETTINGS.provider)

      // The original undecryptable buffer was preserved verbatim before being discarded.
      const recoveredPath = `${settingsFile}.recovered`
      expect(existsSync(recoveredPath)).toBe(true)
      expect(readFileSync(recoveredPath)).toEqual(garbage)
    })

    it("returns a readable .recovered file's content when the main settings.json is corrupt", () => {
      const settingsFile = join(userData, 'settings.json')
      const garbage = Buffer.concat([ENC_V2, Buffer.from('another-invalid-ciphertext-blob')])
      writeFileSync(settingsFile, garbage)
      // A previously-preserved recovery copy, in the legacy plaintext format — readable regardless of
      // which encryption backend is active for this test run.
      writeFileSync(`${settingsFile}.recovered`, JSON.stringify({ provider: 'openai', temperature: 0.42 }), 'utf8')

      const s = getSettings()
      expect(s.provider).toBe('openai')
      expect(s.temperature).toBe(0.42)
    })

    it('preserves nothing and creates no .recovered file when settings.json has never existed', () => {
      const settingsFile = join(userData, 'settings.json')
      // userData is a fresh temp dir — settings.json was never written, so readUserRaw hits ENOENT.
      const s = getSettings()
      expect(s.provider).toBe(DEFAULT_SETTINGS.provider)
      expect(existsSync(`${settingsFile}.recovered`)).toBe(false)
    })

    it('an empty settings.json still recovers the profile', () => {
      const settingsFile = join(userData, 'settings.json')
      writeFileSync(settingsFile, '')
      const recovered = JSON.stringify({
        provider: 'openai',
        profile: { name: 'Ada Example', company: 'Example Studio' }
      })
      writeFileSync(`${settingsFile}.recovered`, recovered, 'utf8')

      const s = getSettings()

      expect(s.profile.name).toBe('Ada Example')
      expect(s.profile.company).toBe('Example Studio')
      expect(s.provider).toBe('openai')
      expect(readFileSync(`${settingsFile}.recovered`, 'utf8')).toBe(recovered)
    })

    it('a whitespace-only settings.json still recovers the profile', () => {
      const settingsFile = join(userData, 'settings.json')
      writeFileSync(settingsFile, ' \n\t')
      writeFileSync(
        `${settingsFile}.recovered`,
        JSON.stringify({ profile: { name: 'Ada Example', company: 'Example Studio' } }),
        'utf8'
      )

      const s = getSettings()

      expect(s.profile.name).toBe('Ada Example')
      expect(s.profile.company).toBe('Example Studio')
    })
  })

  describe('durable settings replace', () => {
    it('writes settings through writeFileDurableSync at the save and the legacy migration', () => {
      const text = readModuleSource(__dirname, './store').text
      const calls = text.match(
        /writeFileDurableSync\(settingsPath\(\), serializeUserRaw\([^)]*\), 0o600, settingsDurableIo\)/g
      )
      expect(calls).toHaveLength(2)
    })
  })

  describe('mcpConnections migration from legacy bidstackEndpointUrl/bidstackConnected/bidstackTools', () => {
    it('synthesizes a mcpConnections[0] entry from the legacy fields on read', () => {
      const settingsFile = join(userData, 'settings.json')
      writeFileSync(
        settingsFile,
        JSON.stringify({
          bidstackEndpointUrl: 'http://localhost:4001/mcp',
          bidstackConnected: true,
          bidstackTools: ['push_meeting_recap']
        }),
        'utf8'
      )

      const s = getSettings()
      expect(s.mcpConnections).toEqual([
        {
          id: 'bidstack',
          kind: 'bidstack',
          label: 'Polo Pre-Sales',
          endpointUrl: 'http://localhost:4001/mcp',
          connected: true,
          tools: ['push_meeting_recap'],
          extraHeaders: {}
        }
      ])
    })

    it('does nothing when there is no legacy endpoint to migrate', () => {
      const s = getSettings()
      expect(s.mcpConnections).toEqual([])
    })

    it('never re-populates mcpConnections once the user explicitly cleared it (a real disconnect)', () => {
      const settingsFile = join(userData, 'settings.json')
      // Legacy fields are still present on disk (never actively cleaned up), but the user has since
      // disconnected through the new UI, which persisted an explicit empty mcpConnections array.
      writeFileSync(
        settingsFile,
        JSON.stringify({
          bidstackEndpointUrl: 'http://localhost:4001/mcp',
          bidstackConnected: true,
          bidstackTools: ['push_meeting_recap'],
          mcpConnections: []
        }),
        'utf8'
      )

      const s = getSettings()
      expect(s.mcpConnections).toEqual([])
    })

    it('leaves a real (non-legacy) mcpConnections entry untouched', () => {
      const settingsFile = join(userData, 'settings.json')
      writeFileSync(
        settingsFile,
        JSON.stringify({
          bidstackEndpointUrl: 'http://localhost:4001/mcp',
          bidstackConnected: true,
          bidstackTools: ['push_meeting_recap'],
          mcpConnections: [
            {
              id: 'plane',
              kind: 'plane',
              label: 'Plane',
              endpointUrl: 'https://mcp.plane.so/http/api-key/mcp',
              connected: true,
              tools: ['workitem'],
              extraHeaders: { 'X-Workspace-slug': 'acme' }
            }
          ]
        }),
        'utf8'
      )

      const s = getSettings()
      expect(s.mcpConnections).toEqual([
        {
          id: 'plane',
          kind: 'plane',
          label: 'Plane',
          endpointUrl: 'https://mcp.plane.so/http/api-key/mcp',
          connected: true,
          tools: ['workitem'],
          extraHeaders: { 'X-Workspace-slug': 'acme' }
        }
      ])
    })
  })

  // A settings.json with a removed provider, backgroundScreenContext and Local AI enabled loads with no
  // allowlist and no locked keys. The removed provider falls back to Cloudflare; the rest is kept.
  describe('M2-0214: settings written by the retired Cahê edition load as the standard edition', () => {
    it('loads without error, falls back from a removed provider, and turns Local AI off', () => {
      const settingsFile = join(userData, 'settings.json')
      writeFileSync(
        settingsFile,
        JSON.stringify({
          provider: 'kimi',
          onboardingDone: true,
          onboardingDoneAt: Date.now(),
          backgroundScreenContext: true,
          localLlm: { enabled: true, useFor: { suggest: false, summary: false, vision: false } }
        }),
        'utf8'
      )

      const s = getSettings()

      expect(s.provider).toBe('cloudflare')
      expect(currentRemovedProviderNotice()).toBe(REMOVED_PROVIDER_NOTICE)
      expect(s.backgroundScreenContext).toBe(true)
      expect(s.localLlm.enabled).toBe(false)
      // No edition ever narrows or locks anything post-removal — same as every other build.
      expect(getAllowedProviders()).toBeNull()
      expect(getLockedKeys()).toEqual([])
    })

    it('rewrites a managed removed provider and fallback order to Cloudflare with the notice', () => {
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ onboardingDone: true }), 'utf8')
      const managedFile = join(userData, 'managed-config.json')
      const managedRaw = JSON.stringify({ provider: 'nvidia', providerFallbackOrder: ['kimi', 'openai'] })
      writeFileSync(managedFile, managedRaw, 'utf8')

      const s = getSettings()

      expect(s.provider).toBe('cloudflare')
      expect(s.providerFallbackOrder).not.toContain('kimi')
      expect(s.providerFallbackOrder).not.toContain('nvidia')
      expect(currentRemovedProviderNotice()).toBe(REMOVED_PROVIDER_NOTICE)
      expect(readFileSync(managedFile, 'utf8')).toBe(managedRaw)
    })

    it('falls back to Cloudflare when a locked managed provider is a removed id', () => {
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ provider: 'openai' }), 'utf8')
      writeFileSync(
        join(userData, 'managed-config.json'),
        JSON.stringify({ provider: 'nvidia', lockedKeys: ['provider'] }),
        'utf8'
      )

      const s = getSettings()

      expect(s.provider).toBe('cloudflare')
      expect(currentRemovedProviderNotice()).toBe(REMOVED_PROVIDER_NOTICE)
    })

    it('clears the Cloudflare notice when an unlocked user provider overrides a removed managed id', () => {
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ provider: 'openai' }), 'utf8')
      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ provider: 'nvidia' }), 'utf8')

      const s = getSettings()

      expect(s.provider).toBe('openai')
      expect(currentRemovedProviderNotice()).toBeNull()
    })

    it('falls back and sets the notice when settings.json is unreadable and managed names a removed id', () => {
      mkdirSync(join(userData, 'settings.json'))
      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ provider: 'nvidia' }), 'utf8')

      const s = getSettings()

      expect(s.provider).toBe('cloudflare')
      expect(currentRemovedProviderNotice()).toBe(REMOVED_PROVIDER_NOTICE)
    })
  })

  describe('Local AI is removed from the product', () => {
    const legacyLocal = {
      enabled: true,
      modelId: 'qwen3.5-0.8b',
      useFor: { suggest: true, summary: true, vision: true },
      fallback: true
    }

    it('turns off an upgraded profile that had local on and moves routing to api', () => {
      writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ onboardingDone: true, localLlm: legacyLocal, routingMode: 'local' }),
        'utf8'
      )
      const s = getSettings()
      expect(s.localLlm.enabled).toBe(false)
      expect(s.localLlm.fallback).toBe(false)
      expect(s.localLlm.useFor).toEqual({ suggest: false, summary: false, vision: false })
      expect(s.routingMode).toBe('api')
    })

    it('moves a stored auto routing mode to api and defaults a fresh profile to api', () => {
      expect(getSettings().routingMode).toBe('api')
      resetSettingsCacheForTests()
      writeFileSync(join(userData, 'settings.json'), JSON.stringify({ routingMode: 'auto' }), 'utf8')
      expect(getSettings().routingMode).toBe('api')
    })

    it('coerces a settings write that enables local or routes to local, in memory and on disk', () => {
      const saved = setSettings({ localLlm: legacyLocal, routingMode: 'local' })
      expect(saved.localLlm.enabled).toBe(false)
      expect(saved.localLlm.fallback).toBe(false)
      expect(saved.routingMode).toBe('api')
      const persisted = readPersisted(join(userData, 'settings.json')) as {
        localLlm?: { enabled: boolean; fallback: boolean }
        routingMode?: string
      }
      expect(persisted.localLlm?.enabled).toBe(false)
      expect(persisted.localLlm?.fallback).toBe(false)
      expect(persisted.routingMode).toBe('api')
    })

    it('ignores a managed policy that tries to enable local', () => {
      writeFileSync(
        join(userData, 'managed-config.json'),
        JSON.stringify({ localLlm: legacyLocal, routingMode: 'local' }),
        'utf8'
      )
      const s = getSettings()
      expect(s.localLlm.enabled).toBe(false)
      expect(s.localLlm.fallback).toBe(false)
      expect(s.routingMode).toBe('api')
    })
  })

  describe('listDustAgents', () => {
    beforeEach(() => {
      setSettings({ dustWorkspaceId: 'ws-1' })
      setApiKey('dust', 'test-dust-key')
    })

    it('empty or restricted list is not ok', async () => {
      getAgentConfigurations.mockResolvedValue({ isErr: () => false, value: [] })
      const result = await listDustAgents()
      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'list' })
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/no agents/i)
    })

    it('archived-only list is empty after the active filter and is not ok', async () => {
      getAgentConfigurations.mockResolvedValue({
        isErr: () => false,
        value: [{ sId: 'gone', name: 'Archived', status: 'archived' }]
      })
      const result = await listDustAgents()
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/no agents/i)
    })

    it('requests view:list and returns only active (and status-undefined) agents, mapped to picker shape', async () => {
      getAgentConfigurations.mockResolvedValue({
        isErr: () => false,
        value: [
          {
            sId: 'agent-active',
            name: 'Active Agent',
            description: 'An active agent',
            status: 'active',
            scope: 'workspace',
            model: { providerId: 'anthropic', modelId: 'claude-sonnet' }
          },
          {
            sId: 'agent-archived',
            name: 'Archived Agent',
            description: 'Should be filtered out',
            status: 'archived',
            scope: 'workspace',
            model: { providerId: 'anthropic', modelId: 'claude-sonnet' }
          },
          {
            sId: 'agent-draft',
            name: 'Draft Agent',
            description: 'Should be filtered out',
            status: 'draft',
            scope: 'workspace',
            model: { providerId: 'openai', modelId: 'gpt-4o' }
          },
          {
            sId: 'agent-no-status',
            name: 'No Status Agent',
            description: 'Undefined status is treated as active',
            scope: 'workspace',
            model: { providerId: 'openai', modelId: 'gpt-4o-mini' }
          }
        ]
      })

      const result = await listDustAgents()

      // (a) merge all/workspace/published/list so a managed Spotlight Ref agent omitted from
      // view:list still appears. A missing `view` string still empties the Dust endpoint.
      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'all' })
      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'workspace' })
      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'published' })
      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'list' })

      // (b) only 'active' and status-undefined agents survive the filter.
      expect(result.ok).toBe(true)
      expect(result.agents?.map((a) => a.sId).sort()).toEqual(['agent-active', 'agent-no-status'])

      // (c) mapping produces the {sId, name, description, modelProviderId, modelId} picker shape.
      const active = result.agents?.find((a) => a.sId === 'agent-active')
      expect(active).toEqual({
        sId: 'agent-active',
        name: 'Active Agent',
        description: 'An active agent',
        modelProviderId: 'anthropic',
        modelId: 'claude-sonnet'
      })
    })

    it('includes a managed Spotlight Ref agent from workspace/published/all even when view:list omits it', async () => {
      getAgentConfigurations.mockImplementation(({ view }: { view: string }) => {
        if (view === 'list') {
          return Promise.resolve({
            isErr: () => false,
            value: [{ sId: 'user-pickable', name: 'My agent', status: 'active' }]
          })
        }
        if (view === 'workspace' || view === 'published' || view === 'all') {
          return Promise.resolve({
            isErr: () => false,
            value: [
              { sId: 'user-pickable', name: 'My agent', status: 'active' },
              { sId: 'GOr913Zr5V', name: 'Spotlight Ref', status: 'active' }
            ]
          })
        }
        return Promise.resolve({ isErr: () => true, error: { message: `unexpected view ${view}` } })
      })

      const result = await listDustAgents()
      expect(result.ok).toBe(true)
      expect(result.agents?.map((a) => a.sId).sort()).toEqual(['GOr913Zr5V', 'user-pickable'])
    })
  })

  // Cloudflare is the one provider whose endpoint Métis cannot know: each operator deploys their own
  // Worker (holding the Cloudflare ACCOUNT token as a Wrangler secret) and hands out a METIS_PROXY_KEY.
  describe('Cloudflare — operator-supplied endpoint', () => {
    it('refuses to Test a key before the Worker URL is set, without making a network call', async () => {
      // Without this guard the OpenAI SDK falls back to its own default base URL (api.openai.com) and the
      // "Test" button would send the METIS_PROXY_KEY to OpenAI. A sandboxed test has no network, so the
      // specific message (not a connection error) is what proves the guard fired first.
      setSettings({ cloudflareBaseUrl: '' })

      const result = await testApiKey('cloudflare', 'operator-issued-proxy-secret')

      expect(result.ok).toBe(false)
      expect(result.error).toBe('Cloudflare needs your Worker URL in Advanced settings first.')
    })

    it('stores the METIS_PROXY_KEY through the same encrypted path as every other provider key', async () => {
      // The per-user proxy key is a credential, so it must never land in settings.json next to the URL.
      setApiKey('cloudflare', 'operator-issued-proxy-secret')
      setSettings({ cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1' })

      expect(getApiKey('cloudflare')).toBe('operator-issued-proxy-secret')
      const persisted = readPersisted(join(userData, 'settings.json'))
      expect(JSON.stringify(persisted)).not.toContain('operator-issued-proxy-secret')
      // The endpoint itself is not a secret and does belong in settings.
      expect(persisted.cloudflareBaseUrl).toBe('https://metis-ai.example.workers.dev/v1')
    })

    it('MQA-213: Test shows the operator sentence, and never the routing marker that carries it', async () => {
      setSettings({ cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1' })
      // What the Worker actually puts on the wire when Cloudflare rejects the OPERATOR's account token.
      // The '[metis-proxy-config]' prefix exists so the ask path can tell an operator fault from an
      // ordinary 502 blip; it is routing plumbing, and a user cannot act on it.
      chatCompletionsCreate.mockRejectedValue(
        new Error(
          '502 [metis-proxy-config] Cloudflare rejected this proxy account credential. The operator needs to check CLOUDFLARE_API_TOKEN and CF_ACCOUNT_ID.'
        )
      )

      const result = await testApiKey('cloudflare', 'operator-issued-proxy-secret')

      expect(result.ok).toBe(false)
      expect(result.error).toContain('The operator needs to check CLOUDFLARE_API_TOKEN')
      expect(result.error).not.toContain('[metis-proxy-config]')
    })
  })

  describe('testApiKey org allowlist', () => {
    it('refuses a provider blocked by managed-config allowedProviders, without making a network call', async () => {
      const managed = join(userData, 'managed-config.json')
      writeFileSync(managed, JSON.stringify({ allowedProviders: ['anthropic'] }), 'utf8')

      // 'openai' is deliberately excluded from the allowlist above. If the gate didn't short-circuit,
      // this would attempt a real OpenAI network call and fail/hang in the sandboxed test environment —
      // asserting the specific org-policy message (matching attempt()'s wording in index.ts) proves the
      // allowlist gate fired first, not a network failure.
      const result = await testApiKey('openai', 'sk-test-0001')

      expect(result.ok).toBe(false)
      expect(result.error).toBe("GPT · OpenAI is not on your organization's approved provider list.")
    })

    it('still tests an allowed provider normally (allowlist gate does not block permitted providers)', async () => {
      const managed = join(userData, 'managed-config.json')
      writeFileSync(managed, JSON.stringify({ allowedProviders: ['dust'] }), 'utf8')
      setSettings({ dustWorkspaceId: 'ws-1' })
      getAgentConfigurations.mockResolvedValue({
        isErr: () => false,
        value: [{ sId: 'agent-1', name: 'Métis', status: 'active' }]
      })

      const result = await testApiKey('dust', 'test-dust-key')

      expect(result.ok).toBe(true)
      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'list' })
    })

    it('does not gate providers when no allowedProviders policy is set (null = unrestricted)', async () => {
      setSettings({ dustWorkspaceId: 'ws-1' })
      getAgentConfigurations.mockResolvedValue({
        isErr: () => false,
        value: [{ sId: 'agent-1', name: 'Métis', status: 'active' }]
      })

      const result = await testApiKey('dust', 'test-dust-key')

      expect(result.ok).toBe(true)
    })
  })

  describe('testApiKey Dust live list', () => {
    it('fails when Dust returns no agents — empty list is not a working connection', async () => {
      setSettings({ dustWorkspaceId: 'ws-1' })
      getAgentConfigurations.mockResolvedValue({ isErr: () => false, value: [] })

      const result = await testApiKey('dust', 'test-dust-key')

      expect(getAgentConfigurations).toHaveBeenCalledWith({ view: 'list' })
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/no agents/i)
    })

    it('fails loud on 401 instead of reporting the key valid', async () => {
      setSettings({ dustWorkspaceId: 'ws-1' })
      getAgentConfigurations.mockResolvedValue({
        isErr: () => true,
        error: { message: '401 Unauthorized' }
      })

      const result = await testApiKey('dust', 'bad-key')

      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/401/)
    })

    it('refuses to test without a workspace', async () => {
      setSettings({ dustWorkspaceId: '' })
      const result = await testApiKey('dust', 'test-dust-key')
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/workspace/i)
      expect(getAgentConfigurations).not.toHaveBeenCalled()
    })
  })

  // MQA-060 (docs/qa/BUG-LEDGER.md): the Settings input is cleared after a save and never re-renders the
  // secret, so a Test with an empty box must fall back to the STORED key — otherwise the button could only
  // test a freshly pasted key, never the one actually in use.
  describe('testApiKey falls back to the stored key when none is passed (MQA-060)', () => {
    it('tests the saved key on an empty argument instead of returning "No API key provided"', async () => {
      setApiKey('openai', 'sk-stored-openai-key')
      // A dummy allowlist-free env: the network call would run, so pin the allowlist to include openai and
      // assert we got PAST the empty-key floor (the org gate / network is what runs next, not the floor).
      const managed = join(userData, 'managed-config.json')
      writeFileSync(managed, JSON.stringify({ allowedProviders: ['dust'] }), 'utf8') // excludes openai
      const result = await testApiKey('openai', '   ') // empty/whitespace → should use the stored key

      // It reached the allowlist gate (proving the stored key was picked up), not the empty-key floor.
      expect(result.error).not.toBe('No API key provided.')
      expect(result.error).toBe("GPT · OpenAI is not on your organization's approved provider list.")
    })

    it('still returns the no-key error when the box is empty AND nothing is stored', async () => {
      // 'gemini' is never set in this file, so the module-level _apiKeyCache cannot leak a stored key
      // into this assertion the way reusing 'openai' from the test above would.
      const result = await testApiKey('gemini', '')
      expect(result).toEqual({ ok: false, error: 'No API key provided.' })
    })
  })

  describe('removed provider secrets are not released', () => {
    const fixture = 'nvapi-FIXTUREKEY'

    it('returns an empty string after a removed provider key is saved', () => {
      setApiKey('nvidia', fixture)
      const stored = getApiKey('nvidia')
      expect(stored).toBe('')
      expect(stored).not.toContain(fixture)
      expect(getApiKey('nvidia')).toBe('')
    })

    it('does not return NVIDIA_API_KEY for a removed provider', () => {
      setApiKey('nvidia', '')
      vi.stubEnv('NVIDIA_API_KEY', fixture)
      const fromEnv = getApiKey('nvidia')
      expect(fromEnv).toBe('')
      expect(fromEnv).not.toContain(fixture)
    })

    it('returns an empty string for every other removed id, stored or from the environment', () => {
      const ids = [
        ['deepseek', 'DEEPSEEK_API_KEY'],
        ['qwen', 'DASHSCOPE_API_KEY'],
        ['minimax', 'MINIMAX_API_KEY'],
        ['kimi', 'KIMI_API_KEY'],
        ['openrouter', 'OPENROUTER_API_KEY'],
        ['groq', 'GROQ_API_KEY'],
        ['mistral', 'MISTRAL_API_KEY'],
        ['grok', 'XAI_API_KEY']
      ] as const
      for (const [id, envName] of ids) {
        setApiKey(id, fixture)
        const stored = getApiKey(id)
        expect(stored).toBe('')
        expect(stored).not.toContain(fixture)
        setApiKey(id, '')
        vi.stubEnv(envName, fixture)
        const fromEnv = getApiKey(id)
        expect(fromEnv).toBe('')
        expect(fromEnv).not.toContain(fixture)
      }
    })

    it('encrypts a legacy plaintext key for a removed provider and does not return it', () => {
      vi.spyOn(safeStorage, 'encryptString').mockImplementation((v: string) =>
        Buffer.from('B64:' + Buffer.from(v, 'utf8').toString('base64'))
      )
      vi.spyOn(safeStorage, 'decryptString').mockImplementation((b: Buffer) => {
        const s = b.toString('utf8')
        return s.startsWith('B64:') ? Buffer.from(s.slice(4), 'base64').toString('utf8') : s
      })
      const prev = process.env.NVIDIA_API_KEY
      delete process.env.NVIDIA_API_KEY
      try {
        setApiKey('nvidia', fixture)
        setApiKey('nvidia', '')
        const keyFile = join(userData, 'key-nvidia.bin')
        writeFileSync(keyFile, Buffer.from(`plain:${fixture}`))
        const key = getApiKey('nvidia')
        expect(key).toBe('')
        expect(key).not.toContain(fixture)
        const after = readFileSync(keyFile)
        expect(after.subarray(0, 6).toString('utf8')).not.toBe('plain:')
        expect(after.toString('utf8')).not.toContain(fixture)
      } finally {
        if (prev === undefined) delete process.env.NVIDIA_API_KEY
        else process.env.NVIDIA_API_KEY = prev
      }
    })

    it('does not call the OpenAI client when testing a removed provider key', async () => {
      const result = await testApiKey('nvidia', fixture)
      expect(chatCompletionsCreate).not.toHaveBeenCalled()
      expect(result).toEqual({ ok: false, error: 'That provider is no longer available.' })
      expect(JSON.stringify(result)).not.toContain(fixture)
    })

    it('does not test a removed provider when the box is empty and the env var is set', async () => {
      vi.stubEnv('NVIDIA_API_KEY', fixture)
      const result = await testApiKey('nvidia', '   ')
      expect(chatCompletionsCreate).not.toHaveBeenCalled()
      expect(result).toEqual({ ok: false, error: 'That provider is no longer available.' })
      expect(JSON.stringify(result)).not.toContain(fixture)
    })
  })
})
