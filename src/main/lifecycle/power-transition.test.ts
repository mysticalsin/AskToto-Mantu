import { describe, expect, it, vi } from 'vitest'
import { createPowerTransitionCoordinator, type PowerTransitionEvent } from './power-transition'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('createPowerTransitionCoordinator', () => {
  it('runs transitions sequentially and fences stale pre-sleep callbacks on wake', async () => {
    const trace: string[] = []
    const suspendGate = deferred()

    const coordinator = createPowerTransitionCoordinator({
      onSuspend: async (ctx) => {
        trace.push(`suspend:start:gen${ctx.generation}`)
        await suspendGate.promise
        // By the time suspendGate resolves, resume has arrived -> must be fenced!
        const ran = await ctx.runIfCurrent(() => {
          trace.push('suspend:stale-side-effect')
          return true
        })
        trace.push(`suspend:end:stale=${ctx.isStale()}:ran=${ran}`)
      },
      onResume: async (ctx) => {
        trace.push(`resume:start:gen${ctx.generation}`)
        await ctx.runIfCurrent(() => {
          trace.push('resume:recover-audio-and-hud')
        })
      }
    })

    const suspendPromise = coordinator.handle('suspend')
    const resumePromise = coordinator.handle('resume')

    // Resume must not start until suspend settles.
    expect(trace).toEqual(['suspend:start:gen1'])
    expect(coordinator.getSnapshot()).toMatchObject({
      generation: 2,
      state: 'awake',
      isSuspended: false,
      inFlight: true
    })

    suspendGate.resolve()
    const [suspendApplied, resumeApplied] = await Promise.all([suspendPromise, resumePromise])

    expect(suspendApplied).toBe(false)
    expect(resumeApplied).toBe(true)
    expect(trace).toEqual([
      'suspend:start:gen1',
      'suspend:end:stale=true:ran=null',
      'resume:start:gen2',
      'resume:recover-audio-and-hud'
    ])
    expect(coordinator.getSnapshot().inFlight).toBe(false)
  })

  it('skips queued stale intermediate transitions when a newer event supersedes them', async () => {
    const firstGate = deferred()
    const ran: string[] = []

    const coordinator = createPowerTransitionCoordinator({
      onSuspend: async () => {
        ran.push('suspend')
        await firstGate.promise
      },
      onResume: async () => {
        ran.push('resume')
      },
      onLockScreen: async () => {
        ran.push('lock-screen')
      }
    })

    const p1 = coordinator.handle('suspend')
    const p2 = coordinator.handle('resume') // superseded before it starts
    const p3 = coordinator.handle('lock-screen') // latest generation

    firstGate.resolve()
    await Promise.all([p1, p2, p3])
    expect(ran).toEqual(['suspend', 'lock-screen'])
    expect(coordinator.getSnapshot().state).toBe('locked')
  })

  it('isolates handler errors so later transitions still execute and detaches cleanly', async () => {
    const onError = vi.fn()
    const onUnlockScreen = vi.fn()
    const listeners = new Map<PowerTransitionEvent, Set<() => void>>()
    const powerMonitor = {
      on: vi.fn((event: PowerTransitionEvent, fn: () => void) => {
        const set = listeners.get(event) ?? new Set()
        set.add(fn)
        listeners.set(event, set)
      }),
      removeListener: vi.fn((event: PowerTransitionEvent, fn: () => void) => {
        listeners.get(event)?.delete(fn)
      })
    }

    const coordinator = createPowerTransitionCoordinator({
      onLockScreen: async () => {
        throw new Error('hud hide boom')
      },
      onUnlockScreen,
      onError
    })

    const dispose = coordinator.attach(powerMonitor)
    for (const fn of listeners.get('lock-screen') ?? []) fn()
    for (const fn of listeners.get('unlock-screen') ?? []) fn()
    await coordinator.whenIdle()

    expect(onError).toHaveBeenCalledWith('lock-screen', 1, expect.any(Error))
    expect(onUnlockScreen).toHaveBeenCalledTimes(1)

    dispose()
    expect(powerMonitor.removeListener).toHaveBeenCalledTimes(4)
  })

  it('returns to locked after lock-screen -> suspend -> resume and serializes synchronous re-entrant handle()', async () => {
    const order: string[] = []
    const lockGate = deferred()
    let coordinator!: ReturnType<typeof createPowerTransitionCoordinator>
    coordinator = createPowerTransitionCoordinator({
      onLockScreen: async () => {
        order.push('lock:start')
        // Synchronous re-entrant call while lock-screen is still running
        void coordinator.handle('suspend')
        await lockGate.promise
        order.push('lock:end')
      },
      onSuspend: async () => {
        order.push('suspend')
      },
      onResume: async () => {
        order.push('resume')
      }
    })

    const pLock = coordinator.handle('lock-screen')
    expect(order).toEqual(['lock:start'])
    lockGate.resolve()
    await pLock
    await coordinator.whenIdle()
    expect(order).toEqual(['lock:start', 'lock:end', 'suspend'])
    expect(coordinator.getSnapshot()).toMatchObject({ state: 'suspended', isSuspended: true, isLocked: true })

    await coordinator.handle('resume')
    expect(coordinator.getSnapshot()).toMatchObject({ state: 'locked', isSuspended: false, isLocked: true })
  })
})
