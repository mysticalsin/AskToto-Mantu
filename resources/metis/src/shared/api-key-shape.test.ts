import { describe, expect, it, vi } from 'vitest'
import { apiKeyStorageCopy } from './encryption-at-rest-copy'
import { PROVIDERS, type ProviderId } from './providers'
import { apiKeyTail, classifyApiKey } from './api-key-shape'

const fake = (prefix: string, rest = 24): string => prefix + 'x'.repeat(rest)

describe('classifyApiKey', () => {
  it.each([
    ['anthropic', fake('sk-ant-')],
    ['kimi', fake('sk-kimi-')],
    ['openrouter', fake('sk-or-')],
    ['openai', fake('sk-proj-')],
    ['openai', fake('sk-admin-')],
    ['openai', fake('sk-svcacct-')],
    ['nvidia', fake('nvapi-')],
    ['groq', fake('gsk_')],
    ['grok', fake('xai-', 12)],
    ['gemini', fake('AIza', 30)],
    ['minimax', `eyJ${'a'.repeat(12)}.${'b'.repeat(12)}.${'c'.repeat(12)}`]
  ] as const)('reads a %s key from its prefix', (provider, key) => {
    expect(classifyApiKey(key, null)).toEqual({ kind: 'one', provider })
  })

  it('asks which provider when a bare sk- key is shared', () => {
    const verdict = classifyApiKey(fake('sk-'), null)
    expect(verdict.kind).toBe('choice')
    if (verdict.kind !== 'choice') return
    expect(verdict.providers).toEqual(['openai', 'deepseek', 'qwen', 'mistral', 'dust', 'cloudflare', 'custom'])
    expect(verdict.providers).not.toContain('anthropic')
    expect(verdict.providers).not.toContain('claude-cli')
  })

  it('asks which unprefixed provider for a token with no known prefix', () => {
    expect(classifyApiKey('m'.repeat(32), null)).toEqual({
      kind: 'choice',
      providers: ['mistral', 'cloudflare', 'custom']
    })
  })

  it('does not treat an operator secret as a unique provider', () => {
    const verdict = classifyApiKey('an-operator-chosen-shared-secret', null)
    expect(verdict.kind).toBe('choice')
  })

  it('collapses a filtered choice to the one allowed provider', () => {
    expect(classifyApiKey(fake('sk-'), ['dust'])).toEqual({ kind: 'one', provider: 'dust' })
  })

  it('blocks a unique prefix the organization does not allow', () => {
    expect(classifyApiKey(fake('sk-ant-'), ['openai'])).toEqual({ kind: 'blocked' })
  })

  it('blocks a shared shape when every candidate is outside the allowlist', () => {
    expect(classifyApiKey(fake('sk-'), ['anthropic'])).toEqual({ kind: 'blocked' })
  })

  it('rejects empty, blank, and short input', () => {
    expect(classifyApiKey('', null)).toEqual({ kind: 'empty' })
    expect(classifyApiKey('   ', null)).toEqual({ kind: 'empty' })
    expect(classifyApiKey('short', null)).toEqual({ kind: 'short' })
    expect(classifyApiKey('!!!not-a-key!!!', null)).toEqual({ kind: 'short' })
  })

  it('never names a provider the registry does not support', () => {
    const supported = new Set(Object.keys(PROVIDERS))
    const samples = [fake('sk-ant-'), fake('sk-'), 'm'.repeat(32), fake('gsk_'), fake('AIza', 30)]
    for (const sample of samples) {
      const verdict = classifyApiKey(sample, null)
      const ids: ProviderId[] =
        verdict.kind === 'one' ? [verdict.provider] : verdict.kind === 'choice' ? verdict.providers : []
      for (const id of ids) expect(supported.has(id)).toBe(true)
    }
  })
})

describe('apiKeyTail', () => {
  it('returns only the last four characters of a long secret', () => {
    const secret = fake('sk-ant-') + 'wxyz'
    expect(apiKeyTail(secret)).toBe('wxyz')
    expect(apiKeyTail(secret)).not.toBe(secret)
    expect(apiKeyTail(`  ${secret}  `)).toBe('wxyz')
  })

  it('returns nothing for a secret short enough that four characters would reveal it', () => {
    expect(apiKeyTail('')).toBe('')
    expect(apiKeyTail('abc')).toBe('')
    expect(apiKeyTail('1234567')).toBe('')
    expect(apiKeyTail('x'.repeat(12) + 'a+b/')).toBe('')
  })

  it('does not log the secret', () => {
    const secret = fake('sk-ant-')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    apiKeyTail(secret)
    const dumped = JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])
    expect(dumped).not.toContain(secret)
    log.mockRestore()
    warn.mockRestore()
    error.mockRestore()
  })
})

describe('storage copy the one field shows', () => {
  it('uses the Windows sentence on Windows and the Mac sentence on macOS', () => {
    expect(apiKeyStorageCopy('windows', true, false)).toBe('Stored encrypted on this device.')
    expect(apiKeyStorageCopy('mac', true, true)).toContain('login Keychain')
    expect(apiKeyStorageCopy('mac', false, false)).toBe('Stored locally (encryption unavailable).')
  })
})
