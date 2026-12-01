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
  it('writes only the tools it turns on, not a snapshot of the ones left alone', async () => {
    const { write } = await run(
      { 'codex-cli': 'live', 'claude-cli': 'signed-out' },
      { cliConnected: { 'claude-cli': false, 'gemini-cli': true }, lastClickedCli: null, provider: 'cloudflare' }
    )
    expect(write.mock.calls[0][0].cliConnected).toEqual({ 'codex-cli': true })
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

  it('does not select Gemini from a login file while the adapter lockdown is off', async () => {
    const found = await detectAiClis({
      resolveBin: async (bin) => (bin === 'gemini' ? '/opt/homebrew/bin/gemini' : null),
      probe: async () => 'unknown',
      loginFile: async (path) => path.includes('oauth_creds.json'),
      dustSignedIn: async () => false
    })
    const write = vi.fn()
    const result = await connectAiClis({
      detect: async () => found,
      read: () => ({ cliConnected: {}, lastClickedCli: null, provider: 'cloudflare' }),
      write,
      allowed: () => null
    })
    expect(result.selected).not.toBe('gemini-cli')
    expect(found.find((row) => row.key === 'gemini-cli')).toMatchObject({ installed: true })
    expect(found.find((row) => row.key === 'gemini-cli')?.signedIn).not.toBe(true)
    expect(write).not.toHaveBeenCalled()
    const payload = JSON.stringify(write.mock.calls)
    expect(payload).not.toContain('gemini-cli')
  })

  it('a live Gemini probe with a login file still does not write the answer provider', async () => {
    const found = await detectAiClis({
      resolveBin: async (bin) => (bin === 'gemini' ? '/opt/homebrew/bin/gemini' : null),
      probe: async (id) => (id === 'gemini-cli' ? 'live' : 'missing'),
      loginFile: async (path) => path.includes('oauth_creds.json'),
      dustSignedIn: async () => false
    })
    const write = vi.fn()
    const result = await connectAiClis({
      detect: async () => found,
      read: () => ({ cliConnected: {}, lastClickedCli: null, provider: 'cloudflare' }),
      write,
      allowed: () => null
    })
    expect(result.selected).not.toBe('gemini-cli')
    expect(found.find((row) => row.key === 'gemini-cli')?.signedIn).not.toBe(true)
    expect(write).not.toHaveBeenCalled()
  })

  it('connects Claude Code and does not write Gemini from the same login file', async () => {
    const found = await detectAiClis({
      resolveBin: async (bin) => (bin === 'gemini' || bin === 'claude' ? `/opt/homebrew/bin/${bin}` : null),
      probe: async (id) => (id === 'claude-cli' ? 'live' : 'unknown'),
      loginFile: async (path) => path.includes('oauth_creds.json'),
      dustSignedIn: async () => false
    })
    const write = vi.fn()
    const result = await connectAiClis({
      detect: async () => found,
      read: () => ({ cliConnected: {}, lastClickedCli: null, provider: 'cloudflare' }),
      write,
      allowed: () => null
    })
    expect(result.selected).toBe('claude-cli')
    expect(found.find((row) => row.key === 'gemini-cli')).toMatchObject({ installed: true, signedIn: null })
    expect(write).toHaveBeenCalledTimes(1)
    const patch = write.mock.calls[0][0] as {
      cliConnected: Record<string, boolean>
      lastClickedCli: string
      provider: string
    }
    expect(patch.provider).toBe('claude-cli')
    expect(patch.lastClickedCli).toBe('claude-cli')
    expect(patch.cliConnected['claude-cli']).toBe(true)
    expect(Object.keys(patch.cliConnected)).toEqual(['claude-cli'])
    expect(JSON.stringify(patch)).not.toContain('gemini-cli')
  })

  it('writes only connection choices, never a key, token, or credential field', async () => {
    const allowed = ['cliConnected', 'lastClickedCli', 'provider']
    const secretState = {
      cliConnected: {},
      lastClickedCli: null,
      provider: 'cloudflare' as const,
      apiKey: 'sk-test-should-not-leak',
      token: 'tok-should-not-leak',
      credential: 'cred-should-not-leak'
    }
    const write = vi.fn()
    await connectAiClis({
      detect: () => detectWith({ 'claude-cli': 'live' }),
      read: () => secretState,
      write,
      allowed: () => null
    })
    expect(write).toHaveBeenCalledTimes(1)
    const payload = write.mock.calls[0][0] as Record<string, unknown>
    expect(Object.keys(payload).length).toBeGreaterThan(0)
    for (const key of Object.keys(payload)) expect(allowed).toContain(key)
    const encoded = JSON.stringify(payload)
    expect(encoded).not.toMatch(/sk-test-should-not-leak|tok-should-not-leak|cred-should-not-leak/)
    expect(encoded).not.toMatch(/apiKey|token|credential|secret|password|authorization/i)
  })
})

describe('detectAiClis version', () => {
  it('reads --version for an installed tool and keeps only the number', async () => {
    const calls: Array<[string, string[]]> = []
    const found = await detectAiClis({
      resolveBin: async (bin) => (bin === 'claude' || bin === 'codex' ? bin : null),
      probe: async (id) => (id === 'claude-cli' ? 'live' : id === 'codex-cli' ? 'signed-out' : 'missing'),
      runStatus: async (bin, args) => {
        calls.push([bin, [...args]])
        if (args[0] !== '--version') return { stdout: 'Logged in', stderr: '' }
        if (bin === 'claude') return { stdout: 'claude 2.1.4 (person@example.com)\n', stderr: '' }
        return { stdout: 'C:\\Users\\someone\\codex.exe\n', stderr: '' }
      }
    })
    const versions = calls.filter((call) => call[1][0] === '--version').map((call) => call[0])
    expect(versions.sort()).toEqual(['claude', 'codex'])
    expect(found.find((row) => row.key === 'claude-cli')?.version).toBe('2.1.4')
    expect(found.find((row) => row.key === 'codex-cli')).toMatchObject({
      installed: true,
      signedIn: false,
      version: null
    })
    expect(JSON.stringify(found)).not.toContain('example.com')
    expect(JSON.stringify(found)).not.toContain('Users')
  })

  it('a version probe that never returns still lists the tool', async () => {
    vi.useFakeTimers()
    try {
      const pending = detectAiClis({
        resolveBin: async (bin) => (bin === 'claude' ? '/bin/claude' : null),
        probe: async (id) => (id === 'claude-cli' ? 'live' : 'missing'),
        runStatus: () => new Promise(() => undefined)
      })
      await vi.advanceTimersByTimeAsync(2_000)
      const found = await pending
      expect(found.find((row) => row.key === 'claude-cli')).toMatchObject({
        installed: true,
        signedIn: true,
        version: null
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a throwing version probe does not hide a signed-in tool', async () => {
    const found = await detectAiClis({
      resolveBin: async (bin) => (bin === 'claude' ? '/bin/claude' : null),
      probe: async (id) => (id === 'claude-cli' ? 'live' : 'missing'),
      runStatus: async () => {
        throw new Error('version failed')
      }
    })
    expect(found.find((row) => row.key === 'claude-cli')).toMatchObject({
      installed: true,
      signedIn: true,
      version: null
    })
  })
})
