import { describe, expect, it, vi } from 'vitest'
import { deferred, mountComponent } from '../../test-helpers/hook-runtime'
import { useSourceToggles } from './useSourceToggles'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const probe: {
  flip(id: string, on: boolean, writeFn: (merged: Record<string, boolean>) => void | Promise<unknown>): void
  on(id: string): boolean
} = {
  flip: () => undefined,
  on: () => false,
}

function Probe({ saved }: { saved: Record<string, boolean> }): null {
  const t = useSourceToggles({ saved })
  probe.flip = (id, on, writeFn) => t.setSource(id, on, writeFn)
  probe.on = t.isOn
  return null
}

const write = (patch: ReturnType<typeof vi.fn>) => (merged: Record<string, boolean>) =>
  patch({ companyIntelSources: merged })

describe('useSourceToggles', () => {
  it('merges pending edits into each save', () => {
    const patch = vi.fn()
    mountComponent(Probe as never, { saved: {} } as never)
    probe.flip('a', true, write(patch))
    probe.flip('b', true, write(patch))
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { a: true, b: true } })
  })
  it('drops pending once saved matches and nothing is in flight', () => {
    const patch = vi.fn()
    const mounted = mountComponent(Probe as never, { saved: {} } as never)
    probe.flip('a', true, write(patch))
    mounted.update({ saved: { a: true } })
    expect(probe.on('a')).toBe(true)
    probe.flip('b', true, write(patch))
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { a: true, b: true } })
  })
  it('clears pending on rejected save for the latest click', async () => {
    const patch = vi.fn(() => Promise.reject(new Error('fail')))
    const mounted = mountComponent(Probe as never, { saved: { a: true } } as never)
    probe.flip('a', false, write(patch))
    await mounted.settle()
    expect(probe.on('a')).toBe(true)
  })
  it('keeps unconfirmed edits across a stale echo', async () => {
    const saves: ReturnType<typeof deferred<void>>[] = []
    const patch = vi.fn(() => {
      const d = deferred<void>()
      saves.push(d)
      return d.promise
    })
    const mounted = mountComponent(Probe as never, { saved: {} } as never)
    probe.flip('a', true, write(patch))
    probe.flip('b', true, write(patch))
    mounted.update({ saved: { a: true } })
    probe.flip('c', true, write(patch))
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { a: true, b: true, c: true } })
    saves[0]!.resolve()
    await mounted.settle()
  })
})