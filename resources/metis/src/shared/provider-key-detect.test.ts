import { describe, expect, it, vi } from 'vitest'
import { PROVIDERS } from './providers'
import {
  EMPTY_KEY_MESSAGE,
  REMOVED_PROVIDER_NOTICE,
  UNKNOWN_KEY_MESSAGE,
  applyRemovedProviderFallback,
  classifyApiKey,
  connectedMessage,
  currentRemovedProviderNotice,
  ORG_KEY_MESSAGE,
  connectBlocked,
  decideConnect,
  decideCustomConnect,
  defaultModelFor,
  isRemovedProvider,
  persistVerifiedKey,
  scrubKey,
  shouldApplyConnect,
  syncRemovedProviderNotice,
  verifyRequest
} from './provider-key-detect'

const ANTHROPIC = 'sk-ant-FIXTUREKEYFIXTURE'
const OPENAI_PROJECT = 'sk-proj-FIXTUREKEYFIXTURE'
const OPENAI_LEGACY = 'sk-FIXTUREKEYFIXTUREKEY'
const GEMINI = 'AIzaFIXTUREKEYFIXTUREKEY12'
const NVIDIA = 'nvapi-FIXTUREKEY'
const GROQ = 'gsk_FIXTUREKEY'
const XAI = 'xai-FIXTUREKEY'
const OPENROUTER = 'sk-or-FIXTUREKEY'
const KIMI = 'sk-kimi-FIXTURE'

describe('classifyApiKey', () => {
  it('maps an Anthropic prefix to Anthropic and nobody else', () => {
    expect(classifyApiKey(`  ${ANTHROPIC}  `)).toEqual({ kind: 'match', providerId: 'anthropic' })
  })

  it('maps an OpenAI project key and a service-account key to OpenAI', () => {
    expect(classifyApiKey(OPENAI_PROJECT)).toEqual({ kind: 'match', providerId: 'openai' })
    expect(classifyApiKey('sk-svcacct-FIXTUREKEYFIXTURE')).toEqual({ kind: 'match', providerId: 'openai' })
  })

  it('does not classify a bare sk- key as OpenAI and does not send it', () => {
    const shared = {
      kind: 'unknown' as const,
      message: 'This key shape is shared, so Métis did not send it.'
    }
    expect(classifyApiKey(OPENAI_LEGACY)).toEqual(shared)
    expect(classifyApiKey(`  ${OPENAI_LEGACY}  `)).toEqual(shared)
    expect(decideConnect(OPENAI_LEGACY, null)).toEqual({ action: 'reject', message: shared.message })
    expect(decideConnect(OPENAI_LEGACY, ['openai'])).toEqual({ action: 'reject', message: shared.message })
    expect(shared.message).not.toContain(OPENAI_LEGACY)
  })

  it('maps a Gemini key prefix to Gemini', () => {
    expect(classifyApiKey(GEMINI)).toEqual({ kind: 'match', providerId: 'gemini' })
  })

  it('recognises removed providers and does not treat them as a match', () => {
    for (const [key, id] of [
      [NVIDIA, 'nvidia'],
      [GROQ, 'groq'],
      [XAI, 'grok'],
      [OPENROUTER, 'openrouter'],
      ['sk-or-FIXTUREKEYFIXTUREKEY', 'openrouter'],
      [KIMI, 'kimi'],
      ['sk-kimi-FIXTUREKEYFIXTUREKEY', 'kimi'],
      ['eyJFIXTURE.FIXTUREKEY.sig', 'minimax']
    ] as const) {
      const found = classifyApiKey(key)
      expect(found.kind).toBe('removed')
      if (found.kind === 'removed') expect(found.providerId).toBe(id)
    }
  })

  it('says when a key is empty, short, or not a known shape', () => {
    expect(classifyApiKey('')).toEqual({ kind: 'empty', message: EMPTY_KEY_MESSAGE })
    expect(classifyApiKey('   ')).toEqual({ kind: 'empty', message: EMPTY_KEY_MESSAGE })
    expect(classifyApiKey('not-a-key')).toEqual({ kind: 'unknown', message: UNKNOWN_KEY_MESSAGE })
    expect(classifyApiKey('sk-short')).toEqual({ kind: 'unknown', message: UNKNOWN_KEY_MESSAGE })
    expect(classifyApiKey('sk-ant-short')).toEqual({ kind: 'unknown', message: UNKNOWN_KEY_MESSAGE })
    expect(classifyApiKey('AIzaSHORT')).toEqual({ kind: 'unknown', message: UNKNOWN_KEY_MESSAGE })
    expect(classifyApiKey('sk-ant- FIXTURE')).toEqual({ kind: 'unknown', message: UNKNOWN_KEY_MESSAGE })
    expect(classifyApiKey('eyJonly')).toEqual({ kind: 'unknown', message: UNKNOWN_KEY_MESSAGE })
  })

  it('uses the same table on every platform', () => {
    expect(classifyApiKey(ANTHROPIC)).toEqual({ kind: 'match', providerId: 'anthropic' })
    expect(classifyApiKey(GEMINI)).toEqual({ kind: 'match', providerId: 'gemini' })
    expect(classifyApiKey(NVIDIA).kind).toBe('removed')
  })
})

describe('verifyRequest', () => {
  it('builds one https models request and keeps the key out of the URL', () => {
    const cases = [
      ['anthropic', ANTHROPIC, 'https://api.anthropic.com/v1/models'],
      ['openai', OPENAI_PROJECT, 'https://api.openai.com/v1/models'],
      ['gemini', GEMINI, 'https://generativelanguage.googleapis.com/v1beta/models']
    ] as const
    for (const [id, key, url] of cases) {
      const req = verifyRequest(id, key)
      expect(req.url).toBe(url)
      expect(req.url.startsWith('https://')).toBe(true)
      expect(req.url).not.toContain(key)
      expect(JSON.stringify(req.headers)).toContain(key)
      expect(req.redirect).toBe('error')
    }
  })

  it('names the registry default model and a Connected-to line', () => {
    expect(defaultModelFor('anthropic')).toBe(PROVIDERS.anthropic.defaultModel)
    expect(defaultModelFor('openai')).toBe(PROVIDERS.openai.defaultModel)
    expect(defaultModelFor('gemini')).toBe(PROVIDERS.gemini.defaultModel)
    expect(connectedMessage('openai')).toBe(`Connected to ${PROVIDERS.openai.label}`)
  })
})

describe('removed provider fallback', () => {
  it('sends a removed active provider back to the default and keeps a one-line notice', () => {
    const raw = { provider: 'deepseek', providerFallbackOrder: ['groq', 'anthropic', 'qwen'] }
    expect(applyRemovedProviderFallback(raw, 'cloudflare')).toBe(REMOVED_PROVIDER_NOTICE)
    expect(raw.provider).toBe('cloudflare')
    expect(raw.providerFallbackOrder).toEqual(['anthropic'])
    expect(REMOVED_PROVIDER_NOTICE).not.toMatch(/\n/)
    for (const id of ['nvidia', 'deepseek', 'qwen', 'minimax', 'kimi', 'openrouter', 'groq', 'mistral', 'grok']) {
      expect(isRemovedProvider(id)).toBe(true)
    }
  })

  it('still coerces the older together and fireworks ids', () => {
    const raw = { provider: 'together' }
    expect(applyRemovedProviderFallback(raw, 'cloudflare')).toBe(REMOVED_PROVIDER_NOTICE)
    expect(raw.provider).toBe('cloudflare')
    const fireworks = { provider: 'fireworks', providerFallbackOrder: ['fireworks'] }
    applyRemovedProviderFallback(fireworks, 'cloudflare')
    expect(fireworks.provider).toBe('cloudflare')
    expect(fireworks.providerFallbackOrder).toEqual([])
  })

  it('leaves a kept provider alone and does not invent a notice', () => {
    const raw = { provider: 'cloudflare', providerFallbackOrder: ['anthropic'] }
    expect(applyRemovedProviderFallback(raw, 'cloudflare')).toBeNull()
    expect(raw).toEqual({ provider: 'cloudflare', providerFallbackOrder: ['anthropic'] })
    expect(isRemovedProvider('anthropic')).toBe(false)
    expect(isRemovedProvider(null)).toBe(false)
  })

  it('holds the notice for Settings and clears it when the next read has nothing to migrate', () => {
    syncRemovedProviderNotice(REMOVED_PROVIDER_NOTICE)
    expect(currentRemovedProviderNotice()).toBe(REMOVED_PROVIDER_NOTICE)
    syncRemovedProviderNotice(null)
    expect(currentRemovedProviderNotice()).toBeNull()
  })
})

describe('key handling helpers', () => {
  it('strips the key out of an error string and drops a message that was only the key', () => {
    expect(scrubKey(`rejected ${OPENAI_PROJECT} now`, OPENAI_PROJECT)).toBe('rejected  now')
    expect(scrubKey(OPENAI_PROJECT, OPENAI_PROJECT)).toBe('')
    expect(scrubKey('plain', '')).toBe('plain')
  })

  it('ignores a verify result from an older paste', () => {
    expect(shouldApplyConnect(2, 2)).toBe(true)
    expect(shouldApplyConnect(1, 2)).toBe(false)
  })

  it('does not verify a removed, empty, or organisation-blocked key', () => {
    expect(decideConnect(NVIDIA, null)).toEqual({
      action: 'reject',
      message: 'That provider is no longer available.'
    })
    expect(decideConnect('   ', null).action).toBe('reject')
    expect(decideConnect(ANTHROPIC, ['openai'])).toMatchObject({ action: 'reject' })
    expect(decideConnect(OPENAI_PROJECT, ['openai'])).toEqual({ action: 'verify', providerId: 'openai' })
    expect(decideConnect(ANTHROPIC, null)).toEqual({ action: 'verify', providerId: 'anthropic' })
  })

  it('refuses a custom endpoint until the URL is https and the organisation allows it', () => {
    expect(decideCustomConnect('  ', 'https://example.test/v1', null)).toMatchObject({ action: 'reject' })
    expect(decideCustomConnect(OPENAI_PROJECT, 'http://example.test/v1', null)).toMatchObject({
      action: 'reject',
      message: 'Add an https base URL in Advanced first.'
    })
    expect(decideCustomConnect(OPENAI_PROJECT, 'https://example.test/v1', ['openai'])).toEqual({
      action: 'reject',
      message: ORG_KEY_MESSAGE
    })
    expect(decideCustomConnect(`  ${OPENAI_PROJECT}  `, 'https://example.test/v1', null)).toEqual({
      action: 'save',
      key: OPENAI_PROJECT
    })
    expect(decideCustomConnect(`  ${OPENAI_LEGACY}  `, 'https://example.test/v1', ['custom'])).toEqual({
      action: 'save',
      key: OPENAI_LEGACY
    })
  })

  it('does not save a removed provider key as a custom endpoint', () => {
    const rejected = { action: 'reject' as const, message: 'That provider is no longer available.' }
    const removed = [
      NVIDIA,
      `  ${NVIDIA}  `,
      OPENROUTER,
      'sk-or-FIXTUREKEY',
      KIMI,
      'sk-kimi-FIXTURE',
      GROQ,
      XAI,
      'eyJFIXTURE.FIXTUREKEY.sig'
    ]
    for (const key of removed) {
      const decision = decideCustomConnect(key, 'https://example.test/v1', null)
      expect(decision).toEqual(rejected)
      expect(JSON.stringify(decision)).not.toContain(key.trim())
      expect(decideCustomConnect(key, 'https://example.test/v1', ['custom'])).toEqual(rejected)
    }
  })

  it('blocks a provider switch while the organisation manages the provider', () => {
    expect(connectBlocked('openai', 'cloudflare', ['provider'], false)).toMatch(/organization/)
    expect(connectBlocked('openai', 'cloudflare', [], true)).toMatch(/organization/)
    expect(connectBlocked('openai', 'openai', ['provider'], true)).toBeNull()
    expect(connectBlocked('gemini', 'cloudflare', [], false)).toBeNull()
  })

  it('saves only the latest verified paste and strips the key from a save error', async () => {
    const save = vi.fn(async () => undefined)
    const verified = {
      ok: true as const,
      providerId: 'openai' as const,
      model: 'gpt-4o',
      message: 'Connected to GPT · OpenAI'
    }
    expect(await persistVerifiedKey(1, 2, OPENAI_PROJECT, verified, save)).toEqual({ state: 'stale' })
    expect(save).not.toHaveBeenCalled()
    expect(await persistVerifiedKey(2, 2, OPENAI_PROJECT, verified, save)).toMatchObject({ state: 'saved' })
    expect(save).toHaveBeenCalledWith('openai', OPENAI_PROJECT)
    const failing = vi.fn(async () => {
      throw new Error(`disk full ${OPENAI_PROJECT}`)
    })
    const failed = await persistVerifiedKey(3, 3, OPENAI_PROJECT, verified, failing)
    expect(failed).toMatchObject({ state: 'error' })
    if (failed.state === 'error') expect(failed.message).not.toContain(OPENAI_PROJECT)
  })
})
