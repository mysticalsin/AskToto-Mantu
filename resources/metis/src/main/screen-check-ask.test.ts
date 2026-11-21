import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { COMPANY_AI_OFFLINE } from '@shared/company-ai-copy'
import { OPERATOR_VISION_MODEL } from '@shared/operator-vision'
import type { BackgroundRouteDeps } from './llm/background-route'
import { askVisionForScreenCheck, type ScreenCheckAskDeps } from './screen-check-ask'

const NOT_SET_UP = 'Company AI is not set up for this seat. Ask your administrator.'
const TRANSPORT = { url: 'https://operator.example.test', secret: 'synthetic-secret' }

type StreamOpts = {
  providerId: string
  apiKey: string
  viaOperator?: boolean
  model: string
  freshConversation?: boolean
  req: { mode: string; image?: string }
  handlers: { onDelta: (d: string) => void; onDone: () => void; onError: (e: string) => void }
}

const noRoute: BackgroundRouteDeps = {
  getAllowedProviders: () => null,
  operatorFundedProviders: () => [],
  operatorAskTransport: () => null
}
const operatorRoute: BackgroundRouteDeps = {
  ...noRoute,
  operatorFundedProviders: () => ['cloudflare'],
  operatorAskTransport: () => TRANSPORT
}

function build(route: BackgroundRouteDeps, partial: Partial<Settings> = {}) {
  const createStream = vi.fn((opts: StreamOpts) => {
    opts.handlers.onDelta('VISION_OK a code editor')
    opts.handlers.onDone()
    return { abort: () => {} }
  })
  const deps: ScreenCheckAskDeps = {
    ...route,
    getSettings: () => ({ ...DEFAULT_SETTINGS, ...partial }),
    createStream: createStream as never
  }
  return { deps, createStream }
}

describe('askVisionForScreenCheck', () => {
  it('streams through the Operator vision model with no key', async () => {
    const t = build(operatorRoute)
    const out = await askVisionForScreenCheck('api', 'base64-image', t.deps)
    expect(out.text).toBe('VISION_OK a code editor')
    const opts = t.createStream.mock.calls[0][0]
    expect(opts.viaOperator).toBe(true)
    expect(opts.apiKey).toBe('')
    expect(opts.providerId).toBe('cloudflare')
    expect(opts.model).toBe(OPERATOR_VISION_MODEL)
    expect(opts.freshConversation).toBe(true)
    expect(opts.req.mode).toBe('vision')
    expect(opts.req.image).toBe('base64-image')
  })

  it('with no company route it rejects with the offline line and creates no stream', async () => {
    const t = build(noRoute)
    await expect(askVisionForScreenCheck('api', 'base64-image', t.deps)).rejects.toThrow(NOT_SET_UP)
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('a connected CLI that cannot read images does not make the API check ready', async () => {
    const t = build(noRoute, { cliConnected: { 'claude-cli': true } })
    await expect(askVisionForScreenCheck('api', 'base64-image', t.deps)).rejects.toThrow(NOT_SET_UP)
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('with a company route that no provider can serve it rejects with the offline line', async () => {
    const t = build({ ...operatorRoute, getAllowedProviders: () => ['openai'] })
    await expect(askVisionForScreenCheck('api', 'base64-image', t.deps)).rejects.toThrow(COMPANY_AI_OFFLINE)
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('sends no screenshot when the active provider is on-device, even with the Operator funded', async () => {
    const t = build(operatorRoute, { provider: 'local' })
    await expect(askVisionForScreenCheck('api', 'base64-image', t.deps)).rejects.toThrow()
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('sends no screenshot when vision is set to run on-device, even with the Operator funded', async () => {
    const base = DEFAULT_SETTINGS.localLlm
    const t = build(operatorRoute, { localLlm: { ...base, useFor: { ...base.useFor, vision: true } } })
    await expect(askVisionForScreenCheck('api', 'base64-image', t.deps)).rejects.toThrow()
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('refuses the local backend before any stream is created', async () => {
    const t = build(operatorRoute)
    await expect(askVisionForScreenCheck('local', 'base64-image', t.deps)).rejects.toThrow(
      'No on-device model is available.'
    )
    expect(t.createStream).not.toHaveBeenCalled()
  })
})
