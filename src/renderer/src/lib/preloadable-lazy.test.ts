import { afterEach, describe, expect, it, vi } from 'vitest'
import { attemptChunkReload, isChunkLoadError, preloadableLazy } from './preloadable-lazy'

describe('preloadable-lazy chunk recovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('detects dynamic import chunk errors without matching unrelated runtime errors', () => {
    expect(
      isChunkLoadError(
        new TypeError(
          'Failed to fetch dynamically imported module: file:///app/out/renderer/assets/ProfileEditor-abc.js'
        )
      )
    ).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Network timeout'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
  })

  it('reloads once on chunk mismatch and enforces the cooldown window to avoid loops', () => {
    const store = new Map<string, string>()
    const reload = vi.fn()
    vi.stubGlobal('window', {
      location: { reload },
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v)
        }
      }
    })

    expect(attemptChunkReload(100_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)

    // Inside 15s cooldown: must NOT reload again
    expect(attemptChunkReload(105_000)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)

    // After 15s cooldown: allowed again
    expect(attemptChunkReload(120_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('retries a transient chunk error once before falling back to reload', async () => {
    const Dummy = (): null => null
    let calls = 0
    const view = preloadableLazy(async () => {
      calls++
      if (calls === 1) throw new TypeError('Failed to fetch dynamically imported module: ProfileEditor.js')
      return { default: Dummy }
    })

    await view.preload()
    expect(calls).toBe(2)
  })
})
