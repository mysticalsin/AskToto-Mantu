import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings, type TranscriptLine } from '@shared/ipc'
import type { BackgroundRouteDeps } from './llm/background-route'
import { runImportPolish, type ImportPolishDeps } from './import-polish'

const TRANSPORT = { url: 'https://operator.example.test', secret: 'synthetic-secret' }

const settings = (partial: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  redactSensitive: false,
  ...partial
})

const line = (text: string, t: number): TranscriptLine =>
  ({ name: 'Alex', speaker: 'unknown', text, t }) as TranscriptLine

const lines = [line('uh we we ship friday', 1), line('okay', 2)]

type StreamOpts = {
  providerId: string
  kind: string
  apiKey: string
  viaOperator?: boolean
  handlers: { onDelta: (d: string) => void; onDone: (u: object) => void; onError: (e: string) => void }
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

function build(
  partial: Partial<Settings>,
  route: BackgroundRouteDeps,
  answer: (opts: StreamOpts) => void = (opts) => {
    opts.handlers.onDelta(JSON.stringify(['We ship Friday.', 'Okay.']))
    opts.handlers.onDone({})
  }
) {
  const createStream = vi.fn((opts: StreamOpts) => {
    answer(opts)
    return { abort: () => {} }
  })
  const logWarn = vi.fn()
  const onPolished = vi.fn()
  const deps: ImportPolishDeps = {
    ...route,
    getSettings: () => settings(partial),
    createStream: createStream as never,
    entityNames: () => [],
    logWarn,
    onPolished
  }
  return { deps, createStream, logWarn, onPolished }
}

describe('runImportPolish', () => {
  it('with no company route it returns the input lines unchanged and calls nothing', async () => {
    const t = build({}, noRoute)
    const out = await runImportPolish(lines, t.deps)
    expect(out).toBe(lines)
    expect(t.createStream).not.toHaveBeenCalled()
    expect(t.onPolished).not.toHaveBeenCalled()
  })

  it('with redactSensitive on it never calls createStream, even with a CLI connected', async () => {
    const t = build({ redactSensitive: true, cliConnected: { 'claude-cli': true } }, operatorRoute)
    const out = await runImportPolish(lines, t.deps)
    expect(out).toBe(lines)
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('polishes through a connected CLI with no key and no Operator hop', async () => {
    const t = build({ cliConnected: { 'claude-cli': true } }, noRoute)
    const out = await runImportPolish(lines, t.deps)
    expect(out.map((l) => l.text)).toEqual(['We ship Friday.', 'Okay.'])
    expect(out.map((l) => l.name)).toEqual(['Alex', 'Alex'])
    const opts = t.createStream.mock.calls[0][0]
    expect(opts.providerId).toBe('claude-cli')
    expect(opts.kind).toBe('cli')
    expect(opts.apiKey).toBe('')
    expect(opts.viaOperator).toBe(false)
    expect(t.onPolished).toHaveBeenCalledWith(2)
  })

  it('polishes through the Operator with no key when no CLI is connected', async () => {
    const t = build({}, operatorRoute)
    const out = await runImportPolish(lines, t.deps)
    expect(out.map((l) => l.text)).toEqual(['We ship Friday.', 'Okay.'])
    const opts = t.createStream.mock.calls[0][0]
    expect(opts.providerId).toBe('cloudflare')
    expect(opts.apiKey).toBe('')
    expect(opts.viaOperator).toBe(true)
  })

  it('falls over from a failing CLI to the Operator, and keeps raw lines when every route fails', async () => {
    const failCli = build({ cliConnected: { 'claude-cli': true } }, operatorRoute, (opts) => {
      if (opts.viaOperator) {
        opts.handlers.onDelta(JSON.stringify(['We ship Friday.', 'Okay.']))
        opts.handlers.onDone({})
      } else opts.handlers.onError('cli down')
    })
    const out = await runImportPolish(lines, failCli.deps)
    expect(out.map((l) => l.text)).toEqual(['We ship Friday.', 'Okay.'])
    expect(failCli.createStream).toHaveBeenCalledTimes(2)

    const allFail = build({ cliConnected: { 'claude-cli': true } }, operatorRoute, (opts) =>
      opts.handlers.onError('down')
    )
    const raw = await runImportPolish(lines, allFail.deps)
    expect(raw.map((l) => l.text)).toEqual(lines.map((l) => l.text))
    expect(allFail.logWarn).toHaveBeenCalled()
  })
})
