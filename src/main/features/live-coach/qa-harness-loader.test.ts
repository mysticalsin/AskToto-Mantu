import { describe, expect, it, vi } from 'vitest'
import { loadQaHarness } from './qa-harness-loader'

const harness = { feedTranscript: vi.fn() }
const maker = () => vi.fn(() => harness as never)

describe('loadQaHarness', () => {
  it('returns null for a packaged build and never creates the harness, even with the flag set', () => {
    const create = maker()
    expect(loadQaHarness({ isPackaged: true, flag: '1' }, create)).toBeNull()
    expect(create).not.toHaveBeenCalled()
  })

  it('returns null without the flag, or with any other value, and never creates the harness', () => {
    const create = maker()
    for (const flag of [undefined, '', '0', 'true', ' 1']) {
      expect(loadQaHarness({ isPackaged: false, flag }, create)).toBeNull()
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('creates the harness for an unpackaged build started with the flag', () => {
    const create = maker()
    expect(loadQaHarness({ isPackaged: false, flag: '1' }, create)).toBe(harness)
    expect(create).toHaveBeenCalledTimes(1)
  })
})
