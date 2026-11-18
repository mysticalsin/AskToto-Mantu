import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { CLI_PROVIDER_IDS, PORTAL_CF_DEEPSEEK_PRO, nextAskRoute, workingCliOrder } from '@shared/ask-routing'

vi.mock('electron')

const route = vi.hoisted(() => ({
  funded: [] as string[],
  transport: null as { url: string; secret: string } | null
}))
vi.mock('../operator-ingest', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  operatorFundedProviders: () => route.funded,
  operatorAskTransport: () => route.transport
}))

import { hasUsableProvider, pickProviderCandidates, runCompletion } from './ingest'

const TRANSPORT = { url: 'https://operator.example.test', secret: 'synthetic-secret' }

const settings = (partial: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...partial })

describe('brain extraction follows the company route', () => {
  const saved = process.env.OPENAI_API_KEY
  afterEach(() => {
    route.funded = []
    route.transport = null
    if (saved === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = saved
  })

  it('lists the same providers in the same order as Ask, every candidate with an empty key', () => {
    route.funded = ['cloudflare']
    route.transport = TRANSPORT
    const s = settings({ cliConnected: { 'claude-cli': true, 'codex-cli': true }, lastClickedCli: 'codex-cli' })
    const picked = pickProviderCandidates(s)
    const ask = [
      ...workingCliOrder({ cliConnected: s.cliConnected, lastClickedCli: s.lastClickedCli }),
      nextAskRoute({ cliConnected: s.cliConnected, exhausted: CLI_PROVIDER_IDS, fundedProviders: route.funded })
        .provider
    ]
    expect(picked.map((c) => c.provider)).toEqual(ask)
    expect(picked.every((c) => c.key === '')).toBe(true)
    expect(picked[2].operatorTransport).toEqual(TRANSPORT)
    expect(picked[2].model).toBe(PORTAL_CF_DEEPSEEK_PRO)
    expect(picked).toHaveLength(3)
  })

  it('Update Intelligence keeps only the first candidate, so a failing CLI never spends company allowance per window', () => {
    route.funded = ['cloudflare']
    route.transport = TRANSPORT
    const s = settings({ cliConnected: { 'claude-cli': true } })
    const all = pickProviderCandidates(s)
    expect(all.map((c) => c.provider)).toEqual(['claude-cli', 'cloudflare'])
    expect(pickProviderCandidates(s, 'intelligence-pass')).toEqual(all.slice(0, 1))
    expect(pickProviderCandidates(s, 'default')).toEqual(all)
  })

  it('Update Intelligence with only the Operator route still has its one candidate', () => {
    route.funded = ['cloudflare']
    route.transport = TRANSPORT
    expect(pickProviderCandidates(settings(), 'intelligence-pass').map((c) => c.provider)).toEqual(['cloudflare'])
  })

  describe('runCompletion with no candidate', () => {
    const NOT_SET_UP = 'Company AI is not set up for this seat. Ask your administrator.'
    const OFFLINE = 'Company AI is offline. Your transcript and notes are saved; try again when you are back online.'

    it('says the seat is not set up when there is no Operator transport', async () => {
      await expect(runCompletion(settings(), 'sys', 'user', 'id')).rejects.toThrow(NOT_SET_UP)
    })

    it('says the seat is not set up when the licence funds no provider', async () => {
      route.transport = TRANSPORT
      await expect(runCompletion(settings(), 'sys', 'user', 'id')).rejects.toThrow(NOT_SET_UP)
    })

    it('says the company AI is offline when the route is set up but nothing can serve the call', async () => {
      route.funded = ['cloudflare']
      route.transport = TRANSPORT
      await expect(runCompletion(settings({ routingMode: 'local' }), 'sys', 'user', 'id')).rejects.toThrow(OFFLINE)
    })
  })

  it('a personal key in the environment changes no route', () => {
    process.env.OPENAI_API_KEY = 'sk-synthetic-personal'
    expect(pickProviderCandidates(settings({ provider: 'openai' }))).toEqual([])
    route.funded = ['cloudflare']
    route.transport = TRANSPORT
    expect(pickProviderCandidates(settings({ provider: 'openai' })).map((c) => c.provider)).toEqual(['cloudflare'])
  })

  it('offline there is no usable provider: no CLI and no Operator transport', () => {
    expect(pickProviderCandidates(settings())).toEqual([])
    expect(hasUsableProvider(settings())).toBe(false)
    route.funded = ['cloudflare']
    expect(hasUsableProvider(settings())).toBe(false)
    route.transport = TRANSPORT
    expect(hasUsableProvider(settings())).toBe(true)
  })

  it('a profile that requires on-device processing has no candidate and nothing is sent', () => {
    route.funded = ['cloudflare']
    route.transport = TRANSPORT
    const s = settings({ routingMode: 'local', cliConnected: { 'claude-cli': true } })
    expect(pickProviderCandidates(s)).toEqual([])
    expect(hasUsableProvider(s)).toBe(false)
  })
})
