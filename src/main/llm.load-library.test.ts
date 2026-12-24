import { beforeEach, describe, expect, it, vi } from 'vitest'

const load = vi.hoisted(() => ({ anthropic: vi.fn(), dust: vi.fn(), openai: vi.fn() }))

// Only which library is asked for counts here: every strategy is a stand-in, so no real SDK is read.
vi.mock('./llm/anthropic', () => ({ loadAnthropicLibrary: load.anthropic, streamAnthropic: vi.fn() }))
vi.mock('./llm/openai', () => ({ loadOpenAILibrary: load.openai, streamOpenAI: vi.fn() }))
vi.mock('./llm/dust-client', () => ({ loadDustLibrary: load.dust }))
vi.mock('./llm/cli', () => ({ streamCli: vi.fn() }))
vi.mock('./llm/dust', () => ({ streamDust: vi.fn() }))
vi.mock('./llm/local', () => ({ streamLocal: vi.fn() }))
vi.mock('./llm/operator-ask', () => ({ streamOperatorAsk: vi.fn() }))
vi.mock('./llm/enterprise-client', () => ({ wrapEnterpriseStream: vi.fn() }))
vi.mock('./logger', () => ({ auditLog: vi.fn() }))

import { loadProviderLibrary } from './llm'

describe('the library read before the first question', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    ['anthropic', ['anthropic']],
    ['dust', ['dust']],
    ['openai', ['openai']],
    ['local', ['openai']],
    ['cli', []]
  ] as const)('for %s it is the one that provider speaks through', (kind, expected) => {
    loadProviderLibrary(kind)
    const loaded = Object.entries(load)
      .filter(([, fn]) => fn.mock.calls.length > 0)
      .map(([name]) => name)
    expect(loaded).toEqual(expected)
  })
})
