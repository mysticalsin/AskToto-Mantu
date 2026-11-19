import { describe, expect, it, vi } from 'vitest'
import { loadQaHarness } from './qa-harness-loader'

const harness = { feedTranscript: vi.fn() }
const loader = () => vi.fn(async () => ({ createQaHarness: () => harness as never }))

describe('loadQaHarness', () => {
  it('returns null for a packaged build and never imports the module, even with the flag set', async () => {
    const load = loader()
    await expect(loadQaHarness({ isPackaged: true, flag: '1' }, load)).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it('returns null without the flag, or with any other value, and never imports the module', async () => {
    const load = loader()
    for (const flag of [undefined, '', '0', 'true', ' 1']) {
      await expect(loadQaHarness({ isPackaged: false, flag }, load)).resolves.toBeNull()
    }
    expect(load).not.toHaveBeenCalled()
  })

  it('loads the harness for an unpackaged build started with the flag', async () => {
    const load = loader()
    await expect(loadQaHarness({ isPackaged: false, flag: '1' }, load)).resolves.toBe(harness)
    expect(load).toHaveBeenCalledTimes(1)
  })
})
