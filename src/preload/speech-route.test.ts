import { describe, expect, it, vi } from 'vitest'
import { SPEECH_ROUTE_IPC } from '../shared/speech-route'
import { createSpeechRoutePreloadApi } from './speech-route'

describe('speech route preload bridge', () => {
  it('forwards a valid report on its one channel and returns main’s answer', async () => {
    const invoke = vi.fn(async () => true)
    const api = createSpeechRoutePreloadApi({ invoke })
    const report = { startedAt: 1_700_000_000_000, phase: 'mid', code: 'TRANSPORT', fromMs: 5 } as const
    await expect(api.speechRouteSwitched(report)).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledExactlyOnceWith(SPEECH_ROUTE_IPC.switched, report)
  })

  it('refuses a report outside the closed vocabulary before it reaches main', async () => {
    const invoke = vi.fn(async () => true)
    const api = createSpeechRoutePreloadApi({ invoke })
    for (const bad of [
      { phase: 'mid', code: 'CONSENT', fromMs: 1 },
      { phase: 'mid', code: 'TRANSPORT', fromMs: 1, text: 'x' },
      { phase: 'mid', code: 'TRANSPORT', fromMs: -1 }
    ])
      await expect(api.speechRouteSwitched(bad as never)).resolves.toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('never throws when main refuses or the channel fails', async () => {
    const report = { phase: 'start', code: 'NOT_READY', fromMs: 0 } as const
    await expect(createSpeechRoutePreloadApi({ invoke: async () => false }).speechRouteSwitched(report)).resolves.toBe(
      false
    )
    await expect(
      createSpeechRoutePreloadApi({
        invoke: async () => {
          throw new Error('closed')
        }
      }).speechRouteSwitched(report)
    ).resolves.toBe(false)
  })
})
