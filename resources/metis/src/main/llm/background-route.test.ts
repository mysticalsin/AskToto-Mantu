import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { PORTAL_CF_DEEPSEEK_FLASH, PORTAL_CF_DEEPSEEK_PRO } from '@shared/ask-routing'
import { COMPANY_AI_OFFLINE } from '@shared/company-ai-copy'
import { OPERATOR_VISION_MODEL } from '@shared/operator-vision'
import { PROVIDERS } from '@shared/providers'
import {
  backgroundStreamFields,
  backgroundUnavailableMessage,
  pickBackgroundCandidates,
  type BackgroundRouteDeps
} from './background-route'

const TRANSPORT = { url: 'https://operator.example.test', secret: 'synthetic-secret' }

const settings = (partial: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...partial })

const deps = (partial: Partial<BackgroundRouteDeps> = {}): BackgroundRouteDeps => ({
  getAllowedProviders: () => null,
  operatorFundedProviders: () => [],
  operatorAskTransport: () => null,
  ...partial
})

const funded = (...ids: string[]): BackgroundRouteDeps =>
  deps({ operatorFundedProviders: () => ids, operatorAskTransport: () => TRANSPORT })

const recap = { capability: 'recap' as const, tier: 'base' as const }
const ids = (list: Array<{ provider: string }>): string[] => list.map((c) => c.provider)

describe('pickBackgroundCandidates', () => {
  const saved = process.env.OPENAI_API_KEY
  afterEach(() => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = saved
  })

  it('a connected CLI first, then the funded Operator provider', () => {
    const out = pickBackgroundCandidates(
      settings({ cliConnected: { 'claude-cli': true } }),
      recap,
      funded('cloudflare')
    )
    expect(ids(out)).toEqual(['claude-cli', 'cloudflare'])
    expect(out.map((c) => c.kind)).toEqual(['cli', 'operator'])
    expect(out.map((c) => c.operatorTransport)).toEqual([undefined, TRANSPORT])
  })

  it('follows the last-clicked CLI, then the other CLI, then the Operator (the Ask order)', () => {
    const s = settings({ cliConnected: { 'claude-cli': true, 'codex-cli': true }, lastClickedCli: 'codex-cli' })
    expect(ids(pickBackgroundCandidates(s, recap, funded('cloudflare')))).toEqual([
      'codex-cli',
      'claude-cli',
      'cloudflare'
    ])
  })

  it('an allowlist that omits the CLI drops it', () => {
    const s = settings({ cliConnected: { 'claude-cli': true } })
    const out = pickBackgroundCandidates(s, recap, {
      ...funded('cloudflare'),
      getAllowedProviders: () => ['cloudflare']
    })
    expect(ids(out)).toEqual(['cloudflare'])
  })

  it('funded providers without a transport give the CLIs only', () => {
    const s = settings({ cliConnected: { 'claude-cli': true } })
    const out = pickBackgroundCandidates(s, recap, deps({ operatorFundedProviders: () => ['cloudflare'] }))
    expect(ids(out)).toEqual(['claude-cli'])
  })

  it('nothing connected and nothing funded is empty', () => {
    expect(pickBackgroundCandidates(settings(), recap, deps())).toEqual([])
    expect(pickBackgroundCandidates(settings(), recap, deps({ operatorAskTransport: () => TRANSPORT }))).toEqual([])
  })

  it('never offers Dust or a provider the Operator does not host', () => {
    const s = settings({ provider: 'dust', dustWorkspaceId: 'ws' })
    expect(pickBackgroundCandidates(s, recap, funded('dust', 'local', 'custom'))).toEqual([])
  })

  it('a personal key in the environment changes no route', () => {
    process.env.OPENAI_API_KEY = 'sk-synthetic-personal'
    const out = pickBackgroundCandidates(settings({ provider: 'openai' }), recap, deps())
    expect(out).toEqual([])
    const withCli = pickBackgroundCandidates(
      settings({ provider: 'openai', cliConnected: { 'claude-cli': true } }),
      recap,
      funded('cloudflare')
    )
    expect(ids(withCli)).toEqual(['claude-cli', 'cloudflare'])
  })

  it('pins the Operator model per tier: Flash for base, Pro for deep', () => {
    const base = pickBackgroundCandidates(settings(), recap, funded('cloudflare'))
    expect(base.map((c) => c.model)).toEqual([PORTAL_CF_DEEPSEEK_FLASH])
    const deep = pickBackgroundCandidates(settings(), { capability: 'recap', tier: 'deep' }, funded('cloudflare'))
    expect(deep.map((c) => c.model)).toEqual([PORTAL_CF_DEEPSEEK_PRO])
  })

  it('vision keeps only providers that can read an image', () => {
    const s = settings({ cliConnected: { 'claude-cli': true, 'codex-cli': true } })
    const vision = { capability: 'askChat' as const, tier: 'base' as const, vision: true }
    const readers = ['claude-cli', 'codex-cli'].filter((p) => PROVIDERS[p as 'claude-cli'].vision)
    expect(ids(pickBackgroundCandidates(s, vision, deps()))).toEqual(readers)
    const cf = pickBackgroundCandidates(settings(), vision, funded('cloudflare'))
    expect(ids(cf)).toEqual(['cloudflare'])
    expect(cf.map((c) => c.model)).toEqual([OPERATOR_VISION_MODEL])
  })

  it('vision drops an Operator provider whose model cannot read images', () => {
    const vision = { capability: 'askChat' as const, tier: 'base' as const, vision: true }
    expect(pickBackgroundCandidates(settings(), vision, funded('groq'))).toEqual([])
  })
})

describe('backgroundStreamFields', () => {
  it('an Operator candidate streams through the Operator with no key', () => {
    const [candidate] = pickBackgroundCandidates(settings(), recap, funded('cloudflare'))
    expect(candidate).toBeDefined()
    const fields = backgroundStreamFields(candidate)
    expect(fields.apiKey).toBe('')
    expect(fields.viaOperator).toBe(true)
    expect(fields.operatorTransport).toEqual(TRANSPORT)
    expect(fields.providerId).toBe('cloudflare')
    expect(fields.kind).toBe(PROVIDERS.cloudflare.kind)
    expect(fields.model).toBe(PORTAL_CF_DEEPSEEK_FLASH)
  })

  it('a CLI candidate streams as a CLI with no key and no Operator', () => {
    const [candidate] = pickBackgroundCandidates(settings({ cliConnected: { 'claude-cli': true } }), recap, deps())
    expect(candidate).toBeDefined()
    const fields = backgroundStreamFields(candidate)
    expect(fields.apiKey).toBe('')
    expect(fields.viaOperator).toBe(false)
    expect(fields.operatorTransport).toBeUndefined()
    expect(fields.kind).toBe('cli')
  })
})

describe('backgroundUnavailableMessage', () => {
  const NOT_SET_UP = 'Company AI is not set up for this seat. Ask your administrator.'

  it('is the offline sentence when the company route is set up for the seat', () => {
    expect(backgroundUnavailableMessage(settings(), funded('cloudflare'))).toBe(COMPANY_AI_OFFLINE)
  })

  it('says the seat is not set up when there is no Operator transport', () => {
    expect(backgroundUnavailableMessage(settings(), deps())).toBe(NOT_SET_UP)
    expect(backgroundUnavailableMessage(settings(), deps({ operatorFundedProviders: () => ['cloudflare'] }))).toBe(
      NOT_SET_UP
    )
  })

  it('says the seat is not set up when the licence funds no provider', () => {
    expect(backgroundUnavailableMessage(settings(), deps({ operatorAskTransport: () => TRANSPORT }))).toBe(NOT_SET_UP)
  })
})
