import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { autoPickDustWorkspace, DustSignInFlow, friendlyDustSignInError, type DustSignInDeps, type DustSignInState } from './dust-sign-in-flow'

// Feature 003 (owner 2026-11-19): Métis asks for Dust sign-in at first run and when needed, with one button.
const MANTU = { sId: 'ws-mantu', name: 'Mantu' }
const OTHER = { sId: 'ws-other', name: 'Sandbox' }

describe('autoPickDustWorkspace (FR-005)', () => {
  it('uses the saved or policy workspace when it is in the list', () => {
    expect(autoPickDustWorkspace([OTHER, MANTU], 'ws-mantu')).toBe(MANTU)
  })
  it('uses the only workspace', () => {
    expect(autoPickDustWorkspace([MANTU], '')).toBe(MANTU)
    expect(autoPickDustWorkspace([MANTU], 'ws-gone')).toBe(MANTU)
  })
  it('asks when there are several and none is preferred', () => {
    expect(autoPickDustWorkspace([MANTU, OTHER], '')).toBeNull()
    expect(autoPickDustWorkspace([MANTU, OTHER], 'ws-gone')).toBeNull()
    expect(autoPickDustWorkspace([], '')).toBeNull()
  })
})

function harness(over: Partial<DustSignInDeps> = {}) {
  let t = 0
  const states: DustSignInState[] = []
  const deps: DustSignInDeps = {
    begin: vi.fn(async () => ({ ok: true, userCode: 'ABCD-EFGH', verificationUri: 'https://signin.example/device', intervalSec: 5, expiresInSec: 300 })),
    poll: vi.fn(async () => ({ status: 'ok', workspaces: [MANTU] })),
    pick: vi.fn(async () => ({ ok: true })),
    installCli: vi.fn(async () => ({ ok: true })),
    useDust: vi.fn(async () => {}),
    preferredWorkspaceId: () => '',
    now: () => t,
    wait: async (ms) => {
      t += ms
    },
    ...over
  }
  const flow = new DustSignInFlow(deps)
  flow.subscribe((s) => states.push(s))
  return { flow, deps, states, phases: () => states.map((s) => s.phase) }
}

describe('DustSignInFlow (FR-002..005)', () => {
  it('one workspace: starts, shows the code, then finishes and makes Dust the provider without a question', async () => {
    const h = harness()
    await h.flow.start()
    expect(h.phases()).toEqual(['starting', 'waiting', 'finishing', 'done'])
    expect(h.states[1]).toEqual({ phase: 'waiting', userCode: 'ABCD-EFGH', verificationUri: 'https://signin.example/device' })
    expect(h.deps.pick).toHaveBeenCalledWith('ws-mantu')
    expect(h.deps.useDust).toHaveBeenCalledTimes(1)
    expect(h.flow.current).toEqual({ phase: 'done', workspaceName: 'Mantu' })
  })

  it('keeps polling while pending and slows down when asked', async () => {
    const results = [{ status: 'pending' }, { status: 'slow_down' }, { status: 'ok', workspaces: [MANTU] }]
    const waits: number[] = []
    let t = 0
    const h = harness({
      poll: vi.fn(async () => results.shift()!),
      now: () => t,
      wait: async (ms) => {
        waits.push(ms)
        t += ms
      }
    })
    await h.flow.start()
    expect(waits).toEqual([5000, 5000, 10000])
    expect(h.flow.current.phase).toBe('done')
  })

  it('several workspaces and none preferred: lets the user choose, then finishes', async () => {
    const h = harness({ poll: vi.fn(async () => ({ status: 'ok', workspaces: [MANTU, OTHER] })) })
    await h.flow.start()
    expect(h.flow.current).toEqual({ phase: 'choosing', workspaces: [MANTU, OTHER] })
    expect(h.deps.pick).not.toHaveBeenCalled()
    await h.flow.choose(OTHER)
    expect(h.deps.pick).toHaveBeenCalledWith('ws-other')
    expect(h.flow.current).toEqual({ phase: 'done', workspaceName: 'Sandbox' })
  })

  it('a failed CLI install never fails sign-in (FR-004)', async () => {
    const h = harness({ installCli: vi.fn(async () => Promise.reject(new Error('npm unreachable'))) })
    await h.flow.start()
    expect(h.deps.installCli).toHaveBeenCalledTimes(1)
    expect(h.flow.current.phase).toBe('done')
  })

  it('an expired code ends in a plain Try again message', async () => {
    const h = harness({ poll: vi.fn(async () => ({ status: 'pending' })), begin: vi.fn(async () => ({ ok: true, userCode: 'X', intervalSec: 5, expiresInSec: 12 })) })
    await h.flow.start()
    expect(h.flow.current).toEqual({ phase: 'error', message: 'The sign-in timed out. Try again.' })
  })

  it('cannot reach Dust: one sentence, no HTTP code', async () => {
    const h = harness({ begin: vi.fn(async () => ({ ok: false, error: 'Could not start Dust sign-in (HTTP 503).' })) })
    await h.flow.start()
    expect(h.flow.current).toEqual({ phase: 'error', message: "Can't reach Dust right now. Check your connection and try again." })
  })

  it('a failed workspace pick is an error and Dust is not made the provider', async () => {
    const h = harness({ pick: vi.fn(async () => ({ ok: false, error: 'Sign-in session expired — start again.' })) })
    await h.flow.start()
    expect(h.flow.current.phase).toBe('error')
    expect(h.deps.useDust).not.toHaveBeenCalled()
  })

  it('an account with no workspace is an error, not an empty list', async () => {
    const h = harness({ poll: vi.fn(async () => ({ status: 'ok', workspaces: [] })) })
    await h.flow.start()
    expect(h.flow.current).toEqual({ phase: 'error', message: 'This Dust account has no workspace Métis can use.' })
  })

  it('cancel stops a running sign-in: a late poll result changes nothing', async () => {
    let release!: () => void
    const h = harness({ poll: vi.fn(() => new Promise<{ status: string }>((r) => (release = () => r({ status: 'ok' })))) })
    const running = h.flow.start()
    await vi.waitFor(() => expect(h.deps.poll).toHaveBeenCalled())
    h.flow.cancel()
    release()
    await running
    expect(h.flow.current).toEqual({ phase: 'idle' })
    expect(h.deps.pick).not.toHaveBeenCalled()
  })
})

describe('friendlyDustSignInError', () => {
  it('keeps one plain sentence', () => {
    expect(friendlyDustSignInError(undefined)).toBe("Dust sign-in didn't finish. Try again.")
    expect(friendlyDustSignInError('Sign in with your Mantu account first.')).toBe('Sign in with your Mantu account first.')
    expect(friendlyDustSignInError('Missing workspace id')).toBe('Missing workspace id.')
  })
})

// Owner rule: the user's own CLI first, then the company AI; Dust is used only when the user picks it in Settings > AI.
describe('Dust is an option, never the default', () => {
  it('a new profile does not start on Dust, and the schema default agrees', () => {
    expect(DEFAULT_SETTINGS.provider).not.toBe('dust')
    expect(BaseSettingsSchema.shape.provider.parse(undefined)).not.toBe('dust')
  })
})
