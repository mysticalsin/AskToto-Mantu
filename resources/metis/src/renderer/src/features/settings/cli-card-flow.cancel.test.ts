/**
 * The Claude Code / Codex card flows when the owner cancels, disconnects or starts again while an install, connect or
 * login wait is still running: the old run must not write over the new state or resurrect a cancelled connection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderId } from '@shared/providers'
import { deferred } from '../../test-helpers/hook-runtime'
import { createCliCardFlow, type CliCardState, type CliFlowApi } from './cli-card-flow'

const ID = 'claude-cli' as const
const SIGNED_OUT = { ok: false, session: 'signed-out' } as const
const SIGNED_IN = { ok: true, version: '1.0.0', session: 'ok' } as const

function harness() {
  const states: CliCardState[] = []
  const api = {
    cliDetect: vi.fn(async () => ({ ok: true })),
    cliInstall: vi.fn(async () => ({ ok: true })),
    cliSetup: vi.fn(async () => ({ ok: true })),
    cliLogin: vi.fn(async () => ({ ok: true })),
    cliTest: vi.fn(async () => SIGNED_OUT as unknown)
  }
  const onConnected = vi.fn()
  const flow = createCliCardFlow({
    api: () => api as unknown as CliFlowApi,
    write: (_id, s) => states.push(s),
    getProvider: () => 'dust' as ProviderId,
    onConnected
  })
  const last = (): CliCardState | undefined => states[states.length - 1]
  return { flow, api, onConnected, states, last }
}

const tick = (ms: number): Promise<void> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('CLI card login wait', () => {
  it('Cancel stops the poll: a session that turns valid later does not reconnect the provider', async () => {
    const h = harness()
    void h.flow.runInstall(ID)
    await tick(0)
    expect(h.last()?.phase).toBe('waiting-for-login')

    h.flow.cancel(ID)
    h.api.cliTest.mockResolvedValue(SIGNED_IN)
    await tick(10_000)

    expect(h.onConnected).not.toHaveBeenCalled()
    expect(h.last()?.phase).toBe('idle')
  })

  it('a cancelled wait does not write the timeout error five minutes later', async () => {
    const h = harness()
    void h.flow.runInstall(ID)
    await tick(0)
    h.flow.cancel(ID)
    await tick(6 * 60 * 1000)

    expect(h.last()?.phase).toBe('idle')
  })

  it('a new Connect takes over: the old wait neither polls on nor overwrites it with a timeout error', async () => {
    const h = harness()
    void h.flow.runInstall(ID)
    await tick(0)
    void h.flow.connect(ID)
    await tick(0)
    expect(h.last()?.phase).toBe('setup-opened')

    await tick(6 * 60 * 1000)

    expect(h.last()?.phase).toBe('setup-opened')
  })

  it('pressing Continue again while the login wait is running opens one login and keeps one poll loop', async () => {
    const h = harness()
    void h.flow.runInstall(ID)
    await tick(0)
    expect(h.last()?.phase).toBe('waiting-for-login')
    expect(h.api.cliLogin).toHaveBeenCalledTimes(1)
    // The wait is armed (the login window is open); a second Continue must not open another one.
    void h.flow.runInstall(ID)
    await tick(0)
    expect(h.api.cliLogin).toHaveBeenCalledTimes(1)
    const before = h.api.cliTest.mock.calls.length

    await tick(2000)

    expect(h.api.cliTest.mock.calls.length - before).toBe(1)
  })

  it('accepts Continue again once the login wait ended with its timeout error', async () => {
    const h = harness()
    void h.flow.runInstall(ID)
    await tick(6 * 60 * 1000)
    expect(h.last()?.phase).toBe('error')
    void h.flow.runInstall(ID)
    await tick(0)

    expect(h.api.cliLogin).toHaveBeenCalledTimes(2)
  })
})

describe('CLI card Continue pressed twice during the install', () => {
  it('sends one install and opens one login', async () => {
    const h = harness()
    const install = deferred<{ ok: boolean }>()
    h.api.cliDetect.mockResolvedValue({ ok: false })
    h.api.cliInstall.mockReturnValue(install.promise)
    void h.flow.runInstall(ID)
    await tick(0)
    expect(h.api.cliInstall).toHaveBeenCalledTimes(1)
    // The install is in flight in main; a second Continue must not start another one.
    void h.flow.runInstall(ID)
    await tick(0)

    expect(h.api.cliInstall).toHaveBeenCalledTimes(1)
  })

  it('accepts Continue again after Cancel, even while the cancelled install is still running', async () => {
    const h = harness()
    const install = deferred<{ ok: boolean }>()
    h.api.cliDetect.mockResolvedValue({ ok: false })
    h.api.cliInstall.mockReturnValue(install.promise)
    void h.flow.runInstall(ID)
    await tick(0)
    h.flow.cancel(ID)
    void h.flow.runInstall(ID)
    await tick(0)

    expect(h.api.cliInstall).toHaveBeenCalledTimes(2)
  })
})

describe('CLI card re-mounted (StrictMode runs the effect cleanup, then the effect again)', () => {
  it('applies results after dispose followed by mount', async () => {
    const h = harness()
    h.api.cliTest.mockResolvedValue(SIGNED_IN)
    h.flow.dispose()
    ;(h.flow as { mount?: () => void }).mount?.()
    await h.flow.connect(ID)

    expect(h.onConnected).toHaveBeenCalledWith(ID)
    expect(h.last()?.phase).toBe('done')
  })
})

describe('CLI card when an IPC call rejects', () => {
  const boom = (): Promise<never> => Promise.reject(new Error('ipc closed'))

  it('detect rejecting leaves Installing for an install error', async () => {
    const h = harness()
    h.api.cliDetect.mockImplementation(boom)
    await h.flow.runInstall(ID).catch(() => {})

    expect(h.last()?.phase).toBe('install-error')
  })

  it('install rejecting leaves Installing for an install error', async () => {
    const h = harness()
    h.api.cliDetect.mockResolvedValue({ ok: false })
    h.api.cliInstall.mockImplementation(boom)
    await h.flow.runInstall(ID).catch(() => {})

    expect(h.last()?.phase).toBe('install-error')
  })

  it('the connection test rejecting leaves Connecting for an error', async () => {
    const h = harness()
    h.api.cliTest.mockImplementation(boom)
    await h.flow.runInstall(ID).catch(() => {})

    expect(h.last()?.phase).toBe('error')
  })

  it('Connect rejecting leaves Connecting for an error', async () => {
    const h = harness()
    h.api.cliTest.mockImplementation(boom)
    await h.flow.connect(ID).catch(() => {})

    expect(h.last()?.phase).toBe('error')
  })

  it('a rejection that lands after Cancel writes nothing', async () => {
    const h = harness()
    const test = deferred<unknown>()
    h.api.cliTest.mockReturnValueOnce(test.promise as Promise<never>)
    const run = h.flow.connect(ID).catch(() => {})
    await tick(0)
    h.flow.cancel(ID)
    test.reject(new Error('ipc closed'))
    await run

    expect(h.last()?.phase).toBe('idle')
  })

  it('Continue works again after a rejected run', async () => {
    const h = harness()
    h.api.cliDetect.mockImplementationOnce(boom)
    await h.flow.runInstall(ID).catch(() => {})
    void h.flow.runInstall(ID)
    await tick(0)

    expect(h.api.cliDetect).toHaveBeenCalledTimes(2)
  })
})

describe('CLI card install and connect', () => {
  it('a cancelled install does not open the terminal when it finishes', async () => {
    const h = harness()
    const install = deferred<{ ok: boolean; needsTerminal?: boolean }>()
    h.api.cliDetect.mockResolvedValueOnce({ ok: false })
    h.api.cliInstall.mockReturnValueOnce(install.promise)
    void h.flow.runInstall(ID)
    await tick(0)

    h.flow.cancel(ID)
    install.resolve({ ok: false, needsTerminal: true })
    await tick(0)

    expect(h.api.cliSetup).not.toHaveBeenCalled()
    expect(h.last()?.phase).toBe('idle')
  })

  it('a cancelled Connect does not mark the provider connected when the test passes late', async () => {
    const h = harness()
    const test = deferred<unknown>()
    h.api.cliTest.mockReturnValueOnce(test.promise)
    void h.flow.connect(ID)
    await tick(0)

    h.flow.cancel(ID)
    test.resolve(SIGNED_IN)
    await tick(0)

    expect(h.onConnected).not.toHaveBeenCalled()
    expect(h.last()?.phase).toBe('idle')
  })
})
