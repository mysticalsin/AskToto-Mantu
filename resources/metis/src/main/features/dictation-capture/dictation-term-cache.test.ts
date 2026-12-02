import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { createDictationRefiner } from './refine'
import { DICTIONARY_READ_MS, createDictationTermCache } from './dictation-term-cache'

describe('createDictationTermCache', () => {
  it('reads ahead of key-down, and first text does no dictionary I/O', async () => {
    const load = vi.fn(async () => ['Zerbinsky'])
    const cache = createDictationTermCache(load)
    await cache.warm()
    expect(load).toHaveBeenCalledTimes(1)
    load.mockClear()
    const refine = createDictationRefiner(() => cache.terms())
    expect(refine('ask Zerbinski about it')).toBe('ask Zerbinsky about it')
    expect(cache.terms()).toEqual(['Zerbinsky'])
    expect(load).not.toHaveBeenCalled()
  })

  it('reads again when asked, so a settings change can refresh the cache', async () => {
    const load = vi.fn(async () => ['Zerbinsky'])
    const cache = createDictationTermCache(load)
    await cache.warm()
    load.mockClear()
    await cache.warm()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('joins one in-flight read instead of opening the dictionary twice', async () => {
    let release: (list: readonly string[]) => void = () => {}
    const load = vi.fn(
      () =>
        new Promise<readonly string[]>((resolve) => {
          release = resolve
        })
    )
    const cache = createDictationTermCache(load)
    const first = cache.warm()
    const second = cache.warm()
    expect(load).toHaveBeenCalledTimes(1)
    release(['Zerbinsky'])
    await expect(first).resolves.toEqual(['Zerbinsky'])
    await expect(second).resolves.toEqual(['Zerbinsky'])
  })

  it('gives up waiting after the bounded cap and still keeps a late result', async () => {
    vi.useFakeTimers()
    try {
      let release: (list: readonly string[]) => void = () => {}
      const load = vi.fn(
        () =>
          new Promise<readonly string[]>((resolve) => {
            release = (list) => resolve(list)
          })
      )
      const cache = createDictationTermCache(load)
      const pending = cache.warm()
      await vi.advanceTimersByTimeAsync(DICTIONARY_READ_MS)
      await expect(pending).resolves.toEqual([])
      expect(cache.terms()).toEqual([])
      expect(DICTIONARY_READ_MS).toBe(1_500)
      release(['Zerbinsky'])
      await Promise.resolve()
      await Promise.resolve()
      expect(cache.terms()).toEqual(['Zerbinsky'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the previous list when a later read fails', async () => {
    let fail = false
    const load = vi.fn(async () => {
      if (fail) throw new Error('unread')
      return ['Zerbinsky']
    })
    const cache = createDictationTermCache(load)
    await cache.warm()
    fail = true
    await expect(cache.warm()).resolves.toEqual(['Zerbinsky'])
    expect(cache.terms()).toEqual(['Zerbinsky'])
  })

  it('is warmed from start and refresh, not from the key-down handler', () => {
    const wiring = readModuleSource(__dirname, '../../voice/voice-actions-wiring').text
    const runtime = readModuleSource(__dirname, '../dictation/dictation-runtime').text
    expect(wiring).toMatch(/createDictationTermCache\(/)
    expect(wiring).toMatch(/warmDictionary/)
    expect(wiring).not.toMatch(/TERM_REFRESH_MS/)
    expect(runtime).toMatch(/warmDictionary\?\.\(\)/)
    const pending = runtime.slice(runtime.indexOf('onPending'))
    expect(pending.slice(0, pending.indexOf('onStatus'))).not.toMatch(/warmDictionary/)
  })

  it('keeps heard and preferred spellings, and does not read again on the repair path', () => {
    const wiring = readModuleSource(__dirname, '../../voice/voice-actions-wiring').text
    expect(wiring).toMatch(/entry\.heard/)
    expect(wiring).toMatch(/entry\.preferred/)
    expect(wiring).toMatch(/createDictationTermCache\(loadDictionary, onDictionaryChanged\)/)
    expect(wiring).toMatch(/dictionary\.terms\(\)/)
    expect(wiring).not.toMatch(/createFreshTermSource\(/)
    expect(wiring).not.toMatch(/TERM_REFRESH_MS/)
  })

  it('keeps the key-down arm and still unloads the recognizer after the burst', () => {
    const runtime = readModuleSource(__dirname, '../dictation/dictation-runtime').text
    expect(runtime).toMatch(/armForKeyDown/)
    expect(runtime).toMatch(/releaseArm\(\)/)
    expect(runtime).toMatch(/scheduleModelRelease/)
    expect(runtime).toMatch(/DICTATION_MODEL_RELEASE_MS/)
  })

  it('loads a word added through the dictionary-changed subscription before the next dictation', async () => {
    const words = ['Zerbinsky']
    const load = vi.fn(async () => words.slice())
    const holder: { fn: (() => void) | null } = { fn: null }
    const cache = createDictationTermCache(load, (fn) => {
      holder.fn = fn
      return () => {
        holder.fn = null
      }
    })
    await cache.warm()
    words.push('Parakeet')
    load.mockClear()
    if (!holder.fn) throw new Error('dictionary listener was not registered')
    holder.fn()
    await vi.waitFor(() => expect(cache.terms()).toEqual(['Zerbinsky', 'Parakeet']))
    expect(load).toHaveBeenCalledTimes(1)
    expect(cache.terms()).toEqual(['Zerbinsky', 'Parakeet'])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('reads again when the dictionary changes during an in-flight load, and ignores the stale list', async () => {
    const pending: Array<(list: readonly string[]) => void> = []
    const load = vi.fn(
      () =>
        new Promise<readonly string[]>((resolve) => {
          pending.push(resolve)
        })
    )
    const holder: { fn: (() => void) | null } = { fn: null }
    const cache = createDictationTermCache(load, (fn) => {
      holder.fn = fn
      return () => undefined
    })
    const first = cache.warm()
    if (!holder.fn) throw new Error('dictionary listener was not registered')
    holder.fn()
    expect(load).toHaveBeenCalledTimes(1)
    pending[0]?.(['stale'])
    await first
    expect(cache.terms()).toEqual([])
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    pending[1]?.(['Zerbinsky'])
    await vi.waitFor(() => expect(cache.terms()).toEqual(['Zerbinsky']))
  })

  it('drops a late stale list when the dictionary changed during a read that hit the cap', async () => {
    vi.useFakeTimers()
    try {
      const pending: Array<(list: readonly string[]) => void> = []
      const load = vi.fn(
        () =>
          new Promise<readonly string[]>((resolve) => {
            pending.push(resolve)
          })
      )
      const holder: { fn: (() => void) | null } = { fn: null }
      const cache = createDictationTermCache(load, (fn) => {
        holder.fn = fn
        return () => undefined
      })
      const first = cache.warm()
      if (!holder.fn) throw new Error('dictionary listener was not registered')
      holder.fn()
      await vi.advanceTimersByTimeAsync(DICTIONARY_READ_MS)
      await expect(first).resolves.toEqual([])
      expect(load).toHaveBeenCalledTimes(2)
      pending[0]?.(['stale'])
      await Promise.resolve()
      await Promise.resolve()
      expect(cache.terms()).toEqual([])
      pending[1]?.(['Zerbinsky'])
      await Promise.resolve()
      await Promise.resolve()
      expect(cache.terms()).toEqual(['Zerbinsky'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('subscribes the production cache to dictionary changes and still does no I/O on key-down', () => {
    const wiring = readModuleSource(__dirname, '../../voice/voice-actions-wiring').text
    expect(wiring).toContain('onDictionaryChanged')
    expect(wiring).toMatch(/createDictationTermCache\(loadDictionary, onDictionaryChanged\)/)
    expect(wiring).not.toMatch(/TERM_REFRESH_MS|setInterval\(/)
    const runtime = readModuleSource(__dirname, '../dictation/dictation-runtime').text
    const pending = runtime.slice(runtime.indexOf('onPending'))
    expect(pending.slice(0, pending.indexOf('onStatus'))).not.toMatch(/warmDictionary|dictionaryList/)
  })

  it('keeps a heard form from the last good read when a later read fails', async () => {
    let fail = false
    const load = vi.fn(async () => {
      if (fail) throw new Error('unread')
      return [{ heard: 'zerbini', preferred: 'Zerbinsky' }]
    })
    const cache = createDictationTermCache(load)
    await cache.warm()
    fail = true
    await expect(cache.warm()).resolves.toEqual([{ heard: 'zerbini', preferred: 'Zerbinsky' }])
    const refine = createDictationRefiner(() => cache.terms())
    expect(refine('ask zerbini about it')).toBe('ask Zerbinsky about it')
    expect(load).toHaveBeenCalledTimes(2)
  })
})
