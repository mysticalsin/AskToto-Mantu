import { describe, expect, it, vi } from 'vitest'
import type { CliProviderId } from '@shared/ask-routing'
import type { CliSessionVerdict } from '@shared/ipc'
import { connectAiClis, detectAiClis, type ConnectState } from './ai-cli-detect'

const detectWith = (
  verdicts: Partial<Record<CliProviderId, CliSessionVerdict>>,
  bins: string[] = [],
  status = 'Logged in as someone'
) =>
  detectAiClis({
    resolveBin: async (bin) => (bins.includes(bin) ? `/usr/local/bin/${bin}` : null),
    probe: async (id) => verdicts[id] ?? 'missing',
    runStatus: async () => ({ stdout: status, stderr: '' })
  })

describe('detectAiClis (read-only)', () => {
  it('maps each verdict to installed and signed-in, in the preferred order', async () => {
    const found = await detectWith({ 'claude-cli': 'live', 'codex-cli': 'signed-out', 'gemini-cli': 'missing' }, [
      'cursor-agent',
      'grok',
      'dust'
    ])
    expect(found.map((f) => [f.key, f.installed, f.signedIn])).toEqual([
      ['claude-cli', true, true],
      ['codex-cli', true, false],
      ['gemini-cli', false, false],
      ['cursor-cli', true, true],
      ['grok-cli', true, null],
      ['dust-cli', true, null]
    ])
  })
  it('Cursor agent is read from its status command and never reported as usable', async () => {
    const out = await detectWith({}, ['cursor-agent'], 'Not logged in')
    expect(out.find((f) => f.key === 'cursor-cli')).toMatchObject({
      installed: true,
      signedIn: false,
      askProvider: null
    })
    const none = await detectWith({}, [])
    expect(none.find((f) => f.key === 'cursor-cli')).toMatchObject({ installed: false, signedIn: null })
  })

  it('a weekly cap still counts as signed in, and a throwing probe is just not found', async () => {
    const found = await detectAiClis({
      resolveBin: async () => null,
      probe: async (id) => {
        if (id === 'codex-cli') throw new Error('boom')
        return 'weekly-limit'
      }
    })
    expect(found.find((f) => f.key === 'claude-cli')).toMatchObject({ installed: true, signedIn: true })
    expect(found.find((f) => f.key === 'codex-cli')).toMatchObject({ installed: false, signedIn: null })
  })
})

describe('connectAiClis', () => {
  const run = async (
    verdicts: Partial<Record<CliProviderId, CliSessionVerdict>>,
    state: Partial<ConnectState> = {},
    allowed: string[] | null = null
  ) => {
    const s: ConnectState = { cliConnected: {}, lastClickedCli: null, provider: 'cloudflare', ...state }
    const write = vi.fn()
    const result = await connectAiClis({
      detect: () => detectWith(verdicts),
      read: () => s,
      write,
      allowed: () => allowed
    })
    return { result, write }
  }

  it('connects every signed-in tool and selects the best one', async () => {
    const { result, write } = await run({ 'codex-cli': 'live', 'gemini-cli': 'live', 'claude-cli': 'signed-out' })
    expect(result.selected).toBe('codex-cli')
    expect(write).toHaveBeenCalledWith({
      cliConnected: { 'codex-cli': true, 'gemini-cli': true },
      lastClickedCli: 'codex-cli',
      provider: 'codex-cli'
    })
  })
  it('keeps a choice that still stands and never touches a signed-out tool', async () => {
    const { result, write } = await run(
      { 'claude-cli': 'live', 'gemini-cli': 'live' },
      { cliConnected: { 'claude-cli': true, 'gemini-cli': true }, lastClickedCli: 'gemini-cli', provider: 'gemini-cli' }
    )
    expect(result.selected).toBe('gemini-cli')
    expect(write).not.toHaveBeenCalled()
  })
  it('the organisation policy decides: a tool it excludes is not connected or selected', async () => {
    const { result, write } = await run({ 'claude-cli': 'live', 'codex-cli': 'live' }, {}, ['codex-cli'])
    expect(result.selected).toBe('codex-cli')
    expect(write.mock.calls[0][0].cliConnected).toEqual({ 'codex-cli': true })
  })
  it('nothing signed in: nothing written', async () => {
    const { result, write } = await run({ 'claude-cli': 'signed-out' })
    expect(result.selected).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })
})
