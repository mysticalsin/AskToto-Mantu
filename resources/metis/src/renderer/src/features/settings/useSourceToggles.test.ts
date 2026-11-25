import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { deferred, mountComponent } from '../../test-helpers/hook-runtime'
import { useSourceToggles } from './useSourceToggles'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ids = ['a', 'b', 'c'] as const
const probe: { flip(id: string, on: boolean): void; on(id: string): boolean } = {
  flip: () => undefined,
  on: () => false,
}

function Probe({
  saved,
  patch,
}: {
  saved: Record<string, boolean>
  patch: (p: Partial<PublicSettings>) => void | Promise<unknown>
}): null {
  const t = useSourceToggles({
    saved,
    buildPatch: (merged) => ({ companyIntelSources: merged }),
    patch,
  })
  probe.flip = t.setSource
  probe.on = t.isOn
  return null
}

describe('useSourceToggles', () => {
  it('merges pending edits into each save', () => {
    const patch = vi.fn()
    mountComponent(Probe as never, { saved: {}, patch } as never)
    probe.flip('a', true)
    probe.flip('b', true)
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { a: true, b: true } })
  })
  it('drops pending once saved matches and nothing is in flight', () => {
    const patch = vi.fn()
    const mounted = mountComponent(Probe as never, { saved: {}, patch } as never)
    probe.flip('a', true)
    mounted.update({ saved: { a: true } })
    expect(probe.on('a')).toBe(true)
    probe.flip('b', true)
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { a: true, b: true } })
  })
  it('clears pending on rejected save for the latest click', async () => {
    const patch = vi.fn(() => Promise.reject(new Error('fail')))
    const mounted = mountComponent(Probe as never, { saved: { a: true }, patch } as never)
    probe.flip('a', false)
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
    const mounted = mountComponent(Probe as never, { saved: {}, patch } as never)
    probe.flip('a', true)
    probe.flip('b', true)
    mounted.update({ saved: { a: true } })
    probe.flip('c', true)
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { a: true, b: true, c: true } })
    saves[0]!.resolve()
    await mounted.settle()
  })
})