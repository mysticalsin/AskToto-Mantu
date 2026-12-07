import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CliProviderId } from '@shared/ask-routing'
import type { CliSessionVerdict } from '@shared/ipc'
import { autoSelectCli, type AutoSelectState, type OfferedStore } from './cli-autoselect'
import { classifyCliStatusOutput } from './cli'

/**
 * Out-of-the-box Ask (floor map P0 #2). The CLIs here are FAKE binaries written into a temp dir, never the real ones:
 * each prints what the real status command prints, and logs its argv so the tests can prove detection only ever runs
 * a read-only status command (no install, no login, no billed turn).
 */
const run = promisify(execFile)
let dir: string
let argvLog: string

function fakeCli(name: 'claude' | 'codex', status: 'in' | 'out' | 'capped' | 'absent'): void {
  if (status === 'absent') return
  const body: Record<string, string> = {
    in:
      name === 'claude'
        ? `console.log('{"loggedIn":true,"authMethod":"claude.ai"}')`
        : `console.log('Logged in using an account')`,
    out:
      name === 'claude'
        ? `console.log('{"loggedIn":false}')`
        : `console.log('Not logged in'); process.exit(1)`,
    capped:
      name === 'claude'
        ? `console.log('{"loggedIn":true}'); console.error('Weekly usage limit reached')`
        : `console.log('Logged in using an account. Weekly usage limit reached')`
  }
  const path = join(dir, `${name}.mjs`)
  writeFileSync(
    path,
    [
      `import { appendFileSync } from 'node:fs'`,
      `appendFileSync(${JSON.stringify(argvLog)}, ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n')`,
      body[status],
      ''
    ].join('\n')
  )
  chmodSync(path, 0o755)
}

/** The production probe's shape (status command, then the real classifier) against the fake binaries. */
function probeFor(id: CliProviderId): Promise<CliSessionVerdict> {
  if (id !== 'claude-cli' && id !== 'codex-cli') return Promise.resolve('missing') // Gemini and Cursor are not installed here
  const name = id === 'claude-cli' ? 'claude' : 'codex'
  const bin = join(dir, `${name}.mjs`)
  if (!existsSync(bin)) return Promise.resolve('missing')
  const args = id === 'claude-cli' ? ['auth', 'status'] : ['login', 'status']
  return run(process.execPath, [bin, ...args]).then(
    (r) => classifyCliStatusOutput(id, r.stdout, r.stderr),
    (e: { stdout?: string; stderr?: string }) =>
      classifyCliStatusOutput(id, e.stdout ?? '', e.stderr ?? '', { failed: true })
  )
}

function harness(initial: Partial<AutoSelectState> = {}, allowed: string[] | null = null) {
  const state: AutoSelectState = { cliConnected: {}, lastClickedCli: null, provider: 'cloudflare', ...initial }
  const offeredSet = new Set<CliProviderId>()
  const offered: OfferedStore = {
    has: (id) => Promise.resolve(offeredSet.has(id)),
    add: (id) => {
      offeredSet.add(id)
      return Promise.resolve()
    },
    delete: (id) => {
      offeredSet.delete(id)
      return Promise.resolve()
    }
  }
  return {
    state,
    offeredSet,
    go: () =>
      autoSelectCli({
        probe: probeFor,
        read: () => ({ ...state, cliConnected: { ...state.cliConnected } }),
        write: (p) => Object.assign(state, p),
        offered,
        allowed: () => allowed
      })
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'metis-fake-cli-'))
  argvLog = join(dir, 'argv.log')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('P0 #2: the signed-in CLI answers Ask with no setup', () => {
  it('Claude Code and Codex both signed in: Claude Code is first, both are connected for failover', async () => {
    fakeCli('claude', 'in')
    fakeCli('codex', 'in')
    const h = harness()
    const r = await h.go()
    expect(r.selected).toBe('claude-cli')
    expect(h.state.cliConnected).toEqual({ 'claude-cli': true, 'codex-cli': true })
    expect(h.state.lastClickedCli).toBe('claude-cli')
    expect(h.state.provider).toBe('claude-cli')
  })

  it('only Codex installed and signed in: Codex is the source', async () => {
    fakeCli('codex', 'in')
    const h = harness()
    expect((await h.go()).selected).toBe('codex-cli')
    expect(h.state.cliConnected).toEqual({ 'codex-cli': true })
    expect(h.state.provider).toBe('codex-cli')
  })

  it('installed but signed out, or absent: nothing is connected and nothing is written', async () => {
    fakeCli('claude', 'out')
    fakeCli('codex', 'absent')
    const h = harness()
    const r = await h.go()
    expect(r).toMatchObject({ selected: null, changed: false })
    expect(h.state).toEqual({ cliConnected: {}, lastClickedCli: null, provider: 'cloudflare' })
  })

  it('a capped Claude Code still counts as signed in, but a live Codex answers first', async () => {
    fakeCli('claude', 'capped')
    fakeCli('codex', 'in')
    const h = harness()
    expect((await h.go()).selected).toBe('codex-cli')
    expect(h.state.cliConnected).toEqual({ 'claude-cli': true, 'codex-cli': true })
  })

  it('a lone capped CLI is still connected (company AI covers the gap)', async () => {
    fakeCli('claude', 'capped')
    const h = harness()
    expect((await h.go()).selected).toBe('claude-cli')
  })

  it('detection is read-only: only status commands ever run, never an install, login or prompt', async () => {
    fakeCli('claude', 'in')
    fakeCli('codex', 'in')
    await harness().go()
    const lines = readFileSync(argvLog, 'utf8').trim().split(/\r?\n/).sort()
    expect(lines).toEqual(['claude auth status', 'codex login status'])
  })

  it('an unreadable probe changes nothing', async () => {
    const h = harness()
    const r = await autoSelectCli({
      probe: () => Promise.reject(new Error('spawn blew up')),
      read: () => h.state,
      write: (p) => Object.assign(h.state, p),
      offered: { has: async () => false, add: async () => {}, delete: async () => {} },
      allowed: () => null
    })
    expect(r).toMatchObject({ selected: null, changed: false })
  })

  it('an organisation allowlist that excludes a CLI keeps it out (never probed, never connected)', async () => {
    fakeCli('claude', 'in')
    fakeCli('codex', 'in')
    const h = harness({}, ['codex-cli', 'cloudflare'])
    expect((await h.go()).selected).toBe('codex-cli')
    expect(h.state.cliConnected).toEqual({ 'codex-cli': true })
    expect(readFileSync(argvLog, 'utf8')).not.toContain('claude')
  })
})

describe('the user stays in charge', () => {
  it('a switch to Codex survives the next start', async () => {
    fakeCli('claude', 'in')
    fakeCli('codex', 'in')
    const h = harness()
    await h.go()
    Object.assign(h.state, { lastClickedCli: 'codex-cli', provider: 'codex-cli' })
    const r = await h.go()
    expect(r.changed).toBe(false)
    expect(h.state.lastClickedCli).toBe('codex-cli')
  })

  it('a Disconnect sticks across starts while the CLI stays signed in', async () => {
    fakeCli('claude', 'in')
    fakeCli('codex', 'in')
    const h = harness()
    await h.go()
    Object.assign(h.state, { cliConnected: { 'claude-cli': false, 'codex-cli': true }, lastClickedCli: 'codex-cli' })
    await h.go()
    expect(h.state.cliConnected['claude-cli']).toBe(false)
  })

  it('signing out forgets the offer, so signing in again later connects it again', async () => {
    fakeCli('claude', 'in')
    const h = harness()
    await h.go()
    Object.assign(h.state, { cliConnected: { 'claude-cli': false }, lastClickedCli: null, provider: 'cloudflare' })
    fakeCli('claude', 'out')
    await h.go()
    expect(h.offeredSet.has('claude-cli')).toBe(false)
    fakeCli('claude', 'in')
    expect((await h.go()).selected).toBe('claude-cli')
    expect(h.state.cliConnected['claude-cli']).toBe(true)
  })

  it('an API-key provider the user chose is not replaced once the CLIs were already offered', async () => {
    fakeCli('claude', 'in')
    const h = harness()
    await h.go()
    Object.assign(h.state, { provider: 'anthropic' })
    await h.go()
    expect(h.state.provider).toBe('anthropic')
  })
})

describe('start-up auto-select never connects a new vendor without a click', () => {
  it('start-up never probes, connects or selects Gemini CLI; Claude Code and Codex still are', async () => {
    const probed: string[] = []
    const written: Array<Partial<AutoSelectState>> = []
    const result = await autoSelectCli({
      probe: async (id) => {
        probed.push(id)
        return 'live'
      },
      read: () => ({ cliConnected: {}, lastClickedCli: null, provider: 'cloudflare' }),
      write: (patch) => void written.push(patch),
      offered: { has: async () => false, add: async () => undefined, delete: async () => undefined },
      allowed: () => null
    })
    expect(probed).toEqual(['claude-cli', 'codex-cli'])
    expect(result.selected).toBe('claude-cli')
    expect(JSON.stringify(written)).not.toContain('gemini')
  })
})
