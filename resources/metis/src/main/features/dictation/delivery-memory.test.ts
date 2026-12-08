import { describe, expect, it } from 'vitest'
import {
  createDeliveryStrategyMemory,
  DELIVERY_IGNORED_THRESHOLD,
  DELIVERY_MEMORY_MAX_ENTRIES,
  DELIVERY_PROBE_INTERVAL,
  deliveryMemoryKey
} from './delivery-memory'

describe('createDeliveryStrategyMemory (V7)', () => {
  it('normalizes keys to lowercased appId and bare host with zero URL paths or queries', () => {
    expect(deliveryMemoryKey({ appId: '  Com.TinySpeck.SlackMacGap ', host: 'https://App.Slack.com/client/T1?secret=1' })).toBe(
      'com.tinyspeck.slackmacgap|app.slack.com'
    )
    expect(deliveryMemoryKey({ appId: 'win:Code.exe', host: null })).toBe('win:code.exe|')
    expect(deliveryMemoryKey({ appId: '   ' })).toBeNull()
  })

  it('switches to paste after 2 consecutive ignored AX writes and self-heals after 20 skipped writes', () => {
    const mem = createDeliveryStrategyMemory()
    const slack = { appId: 'com.tinyspeck.slackmacgap', host: 'app.slack.com' }

    expect(mem.shouldPreferPaste(slack)).toBe(false)

    // 1st ignored AX write -> not yet preferring paste
    mem.recordOutcome(slack, 'ax_ignored')
    expect(mem.shouldPreferPaste(slack)).toBe(false)
    expect(mem.inspect(slack)).toEqual({ consecutiveIgnoredWrites: 1, skippedWritesSinceProbe: 0 })

    // 2nd consecutive ignored AX write -> prefers paste
    mem.recordOutcome(slack, 'ax_ignored')
    expect(mem.shouldPreferPaste(slack)).toBe(true)
    expect(mem.inspect(slack)).toEqual({
      consecutiveIgnoredWrites: DELIVERY_IGNORED_THRESHOLD,
      skippedWritesSinceProbe: 0
    })

    // 20 skipped writes where paste succeeds
    for (let i = 0; i < DELIVERY_PROBE_INTERVAL; i += 1) {
      expect(mem.shouldPreferPaste(slack)).toBe(true)
      mem.recordOutcome(slack, 'paste_succeeded')
    }

    // After 20 skipped writes, probes AX once again
    expect(mem.shouldPreferPaste(slack)).toBe(false)

    // If probe still sees AX ignored, returns to preferring paste for another 20 writes
    mem.recordOutcome(slack, 'ax_ignored')
    expect(mem.shouldPreferPaste(slack)).toBe(true)
    expect(mem.inspect(slack)?.skippedWritesSinceProbe).toBe(0)

    // If probe later succeeds via AX, counters reset to 0
    for (let i = 0; i < DELIVERY_PROBE_INTERVAL; i += 1) {
      mem.recordOutcome(slack, 'paste_succeeded')
    }
    expect(mem.shouldPreferPaste(slack)).toBe(false)
    mem.recordOutcome(slack, 'ax_succeeded')
    expect(mem.shouldPreferPaste(slack)).toBe(false)
    expect(mem.inspect(slack)).toBeNull()
  })

  it('resets counters immediately when paste fails or reads back unchanged', () => {
    const mem = createDeliveryStrategyMemory()
    const key = { appId: 'com.microsoft.VSCode' }
    mem.recordOutcome(key, 'ax_ignored')
    mem.recordOutcome(key, 'ax_ignored')
    expect(mem.shouldPreferPaste(key)).toBe(true)

    mem.recordOutcome(key, 'paste_failed')
    expect(mem.shouldPreferPaste(key)).toBe(false)
    expect(mem.inspect(key)).toBeNull()
  })

  it('evicts the least-recently-used entry once the 64-entry LRU cap is exceeded', () => {
    const mem = createDeliveryStrategyMemory()
    for (let i = 0; i < DELIVERY_MEMORY_MAX_ENTRIES; i += 1) {
      const k = { appId: `com.example.app${i}` }
      mem.recordOutcome(k, 'ax_ignored')
      mem.recordOutcome(k, 'ax_ignored')
    }
    expect(mem.size()).toBe(DELIVERY_MEMORY_MAX_ENTRIES)

    // Touch app0 so app1 becomes the oldest LRU entry
    expect(mem.shouldPreferPaste({ appId: 'com.example.app0' })).toBe(true)

    // Insert 65th entry -> evicts app1, keeps app0
    const extra = { appId: 'com.example.app64' }
    mem.recordOutcome(extra, 'ax_ignored')
    mem.recordOutcome(extra, 'ax_ignored')

    expect(mem.size()).toBe(DELIVERY_MEMORY_MAX_ENTRIES)
    expect(mem.shouldPreferPaste({ appId: 'com.example.app0' })).toBe(true)
    expect(mem.shouldPreferPaste({ appId: 'com.example.app1' })).toBe(false)
    expect(mem.shouldPreferPaste(extra)).toBe(true)
  })

  it('isolates different hosts under the same browser bundle id', () => {
    const mem = createDeliveryStrategyMemory()
    const docs = { appId: 'com.google.Chrome', host: 'docs.google.com' }
    const github = { appId: 'com.google.Chrome', host: 'github.com' }

    mem.recordOutcome(docs, 'ax_ignored')
    mem.recordOutcome(docs, 'ax_ignored')
    expect(mem.shouldPreferPaste(docs)).toBe(true)
    expect(mem.shouldPreferPaste(github)).toBe(false)
  })
})
