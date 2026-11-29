/**
 * The graph card polls while a build is in progress. Main owns that flag and does not push it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GraphStatus, PublicSettings } from '@shared/ipc'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { GraphSection } from './IntelligenceTab'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const settings = {
  graphifyEnabled: true,
  graphifyAutoRebuild: false,
  graphifyBackend: 'auto',
  managedKeys: []
} as unknown as PublicSettings

const building: GraphStatus = {
  enabled: true,
  installed: true,
  backend: 'auto',
  building: true,
  hasGraph: false
}
const idle: GraphStatus = { ...building, building: false, hasGraph: true, nodes: 2, edges: 1 }

function statusQueue(replies: Array<GraphStatus | Error>) {
  const graphifyStatus = vi.fn(async () => {
    const next = replies.shift()
    if (!next) return idle
    if (next instanceof Error) throw next
    return next
  })
  vi.stubGlobal('window', { toto: { graphifyStatus } })
  return graphifyStatus
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve()
}

describe('GraphSection build poll', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reads status again while a build is running, then stops once it is idle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const graphifyStatus = statusQueue([building, idle])
    const mounted = mountComponent(GraphSection, { settings, patch: () => undefined })
    await flush()
    expect(graphifyStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_999)
    expect(graphifyStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(graphifyStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(graphifyStatus).toHaveBeenCalledTimes(2)
  })

  it('does not poll when the snapshot is already idle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const graphifyStatus = statusQueue([idle])
    mountComponent(GraphSection, { settings, patch: () => undefined })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(graphifyStatus).toHaveBeenCalledTimes(1)
  })

  it('drops a poll that was armed when the card unmounts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const graphifyStatus = statusQueue([building, idle])
    const mounted = mountComponent(GraphSection, { settings, patch: () => undefined })
    await flush()
    mounted.unmount()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(graphifyStatus).toHaveBeenCalledTimes(1)
  })

  it('retries the read when a poll fails and the build is still marked running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const graphifyStatus = statusQueue([building, new Error('status unavailable'), idle])
    const mounted = mountComponent(GraphSection, { settings, patch: () => undefined })
    await flush()
    await vi.advanceTimersByTimeAsync(3_000)
    await flush()
    expect(graphifyStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3_000)
    await flush()
    expect(graphifyStatus).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(graphifyStatus).toHaveBeenCalledTimes(3)
  })
})
