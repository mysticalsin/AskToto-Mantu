import { describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_ACT, COACH_EDGE_IPC, COACH_EDGE_STATE } from '../shared/coach-edge'
import { createCoachEdgePreloadApi } from './coach-edge'

function fakeIpc() {
  const listeners = new Map<string, (event: unknown, payload: unknown) => void>()
  return {
    listeners,
    invoke: vi.fn(async () => undefined),
    on: vi.fn(
      (channel: string, handler: (event: unknown, payload: unknown) => void) => void listeners.set(channel, handler)
    ),
    removeListener: vi.fn((channel: string) => void listeners.delete(channel))
  }
}

describe('coach edge preload bridge', () => {
  it('sends the publish and the taps on the one channel, and listens on the two fixed ones', async () => {
    const ipc = fakeIpc()
    const { coachEdge } = createCoachEdgePreloadApi(ipc as never)
    await coachEdge.publish({ enabled: false })
    await coachEdge.open()
    await coachEdge.open(220)
    await coachEdge.shut()
    await coachEdge.act('done')
    expect(ipc.invoke.mock.calls).toEqual([
      [COACH_EDGE_IPC, 'state', { enabled: false }],
      [COACH_EDGE_IPC, 'open', undefined],
      [COACH_EDGE_IPC, 'open', 220],
      [COACH_EDGE_IPC, 'shut', undefined],
      [COACH_EDGE_IPC, 'act', 'done']
    ])
    const seen: unknown[] = []
    const off = coachEdge.onView((v) => seen.push(v))
    ipc.listeners.get(COACH_EDGE_STATE)?.({}, { enabled: true })
    expect(seen).toEqual([{ enabled: true }])
    off()
    expect(ipc.listeners.has(COACH_EDGE_STATE)).toBe(false)
    coachEdge.onAct(() => undefined)
    expect(ipc.listeners.has(COACH_EDGE_ACT)).toBe(true)
  })
})
