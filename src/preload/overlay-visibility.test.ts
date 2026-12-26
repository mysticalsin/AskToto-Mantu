import { EventEmitter } from 'node:events'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { OVERLAY_VISIBILITY_IPC } from '../shared/overlay-visibility-ipc'
import type { TotoApi } from './index'
import { createOverlayVisibilityPreloadApi } from './overlay-visibility'

function fakeIpc() {
  const bus = new EventEmitter()
  return {
    on: (channel: string, listener: (...args: unknown[]) => void) => bus.on(channel, listener),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => bus.removeListener(channel, listener),
    push: (payload: unknown) => bus.emit(OVERLAY_VISIBILITY_IPC.changed, {}, payload),
    count: () => bus.listenerCount(OVERLAY_VISIBILITY_IPC.changed)
  }
}

describe('overlay visibility preload bridge', () => {
  it('is exposed on window.toto', () => {
    expectTypeOf<TotoApi['overlayVisibility']['onChange']>().toBeFunction()
  })

  it('delivers the visible flag, drops malformed and stale payloads', () => {
    const ipc = fakeIpc()
    const api = createOverlayVisibilityPreloadApi(ipc as never)
    const seen: boolean[] = []
    api.overlayVisibility.onChange((visible) => seen.push(visible))
    ipc.push({ visible: false, seq: 2 })
    ipc.push({ visible: 'true', seq: 3 })
    ipc.push({ visible: true, seq: 1 })
    ipc.push({ visible: true, seq: 4 })
    expect(seen).toEqual([false, true])
  })

  it('replays the latest state to a subscriber that arrives after the message (reload while hidden)', () => {
    const ipc = fakeIpc()
    const api = createOverlayVisibilityPreloadApi(ipc as never)
    ipc.push({ visible: false, seq: 1 })
    const seen: boolean[] = []
    api.overlayVisibility.onChange((visible) => seen.push(visible))
    expect(seen).toEqual([false])
  })

  it('after a renderer reload while hidden, a late orb learns hidden, then follows the next show', () => {
    // A reload gives the renderer a fresh preload; main answers did-finish-load before any orb mounts.
    const ipc = fakeIpc()
    const api = createOverlayVisibilityPreloadApi(ipc as never)
    ipc.push({ visible: false, seq: 7 })
    const seen: boolean[] = []
    api.overlayVisibility.onChange(() => {
      throw new Error('a throwing late subscriber still gets the replay safely')
    })
    api.overlayVisibility.onChange((visible) => seen.push(visible))
    ipc.push({ visible: true, seq: 8 })
    expect(seen).toEqual([false, true])
  })

  it('a subscriber before any message hears nothing until main speaks', () => {
    const ipc = fakeIpc()
    const api = createOverlayVisibilityPreloadApi(ipc as never)
    const seen: boolean[] = []
    api.overlayVisibility.onChange((visible) => seen.push(visible))
    expect(seen).toEqual([])
  })

  it('a throwing subscriber does not break the bridge, and unsubscribe removes the listener', () => {
    const ipc = fakeIpc()
    const api = createOverlayVisibilityPreloadApi(ipc as never)
    const seen: boolean[] = []
    api.overlayVisibility.onChange(() => {
      throw new Error('boom')
    })
    const off = api.overlayVisibility.onChange((visible) => seen.push(visible))
    expect(() => ipc.push({ visible: false, seq: 1 })).not.toThrow()
    expect(seen).toEqual([false])
    off()
    ipc.push({ visible: true, seq: 2 })
    expect(seen).toEqual([false])
    expect(ipc.count()).toBe(1)
  })
})
