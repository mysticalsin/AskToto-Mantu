import { afterEach, describe, expect, it } from 'vitest'
import { coachFeedAfterPartition } from '@shared/coach-recall'
import { notifyCoachPartition, registerCoachFeedReset, subscribeCoachPartition } from './coach-partition'

describe('AC-2: partition change clears owner state', () => {
  const previousWindow = globalThis.window

  afterEach(() => {
    globalThis.window = previousWindow
  })

  it('empties a registered coach feed once, and forgets the listener on unsubscribe', () => {
    const seen: unknown[] = []
    const stop = registerCoachFeedReset((feed) => seen.push(feed))
    notifyCoachPartition()
    expect(seen).toEqual([coachFeedAfterPartition()])
    stop()
    notifyCoachPartition()
    expect(seen).toHaveLength(1)
  })

  it('a listener that throws does not keep the next window on the previous owner', () => {
    const seen: unknown[] = []
    const stopThrow = registerCoachFeedReset(() => {
      throw new Error('renderer gone')
    })
    const stop = registerCoachFeedReset((feed) => seen.push(feed))
    expect(() => notifyCoachPartition()).not.toThrow()
    expect(seen).toEqual([coachFeedAfterPartition()])
    stop()
    stopThrow()
  })

  it('does not throw when the preload has no partition event', () => {
    globalThis.window = { toto: {} } as unknown as Window & typeof globalThis.window
    const stop = subscribeCoachPartition(() => {
      throw new Error('should not run')
    })
    expect(stop()).toBeUndefined()
  })

  it('does not throw when the page has no window', () => {
    globalThis.window = undefined as unknown as Window & typeof globalThis.window
    expect(() => subscribeCoachPartition(() => undefined)()).not.toThrow()
  })

  it('runs the listener when main publishes a partition change', () => {
    let listener: (() => void) | null = null
    globalThis.window = {
      toto: {
        onMemoryPartitionChanged: (cb: () => void) => {
          listener = cb
          return () => {
            listener = null
          }
        }
      }
    } as unknown as Window & typeof globalThis.window
    let ran = 0
    const stop = subscribeCoachPartition(() => {
      ran += 1
    })
    listener?.()
    expect(ran).toBe(1)
    stop()
    expect(listener).toBeNull()
  })

  it('ignores a subscribe that returns nothing or throws', () => {
    globalThis.window = {
      toto: { onMemoryPartitionChanged: () => undefined }
    } as unknown as Window & typeof globalThis.window
    expect(() => subscribeCoachPartition(() => undefined)()).not.toThrow()
    globalThis.window = {
      toto: {
        onMemoryPartitionChanged: () => {
          throw new Error('bridge closed')
        }
      }
    } as unknown as Window & typeof globalThis.window
    expect(subscribeCoachPartition(() => undefined)()).toBeUndefined()
  })
})
