import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../test-helpers/hook-runtime'
import { useBootSlow } from './use-boot-slow'

vi.mock('react', async (original) => {
  const runtime = await import('../test-helpers/hook-runtime')
  const react = await original<typeof import('react')>()
  return runtime.installHookRuntime(react)
})

function Probe({ pending }: { pending: boolean }): string {
  const { bootSlow } = useBootSlow(pending)
  return bootSlow ? 'slow' : 'wait'
}

describe('useBootSlow', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays quiet until the wait elapses, then clears when the strip goes away', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    Object.assign(globalThis, { window: globalThis })
    const mounted = mountComponent(Probe, { pending: true })
    expect(mounted.text()).toBe('wait')
    await vi.advanceTimersByTimeAsync(5000)
    await mounted.settle()
    expect(mounted.text()).toBe('slow')
    mounted.update({ pending: false })
    await mounted.settle()
    expect(mounted.text()).toBe('wait')
    mounted.unmount()
  })
})
