import { describe, expect, it } from 'vitest'
import { INTEL_SOURCES } from './company-intel'

describe('R6: slots never ask for personal keys', () => {
  it('every slot source says the company can connect it', () => {
    for (const s of INTEL_SOURCES.filter((x) => x.slot)) {
      expect(s.blurb).toBe('Your company can connect this.')
      expect(s.blurb).not.toMatch(/key/i)
    }
  })
})
