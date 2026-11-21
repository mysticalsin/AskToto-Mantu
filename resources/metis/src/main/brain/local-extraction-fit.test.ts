import { describe, expect, it } from 'vitest'
import { ExtractionDoesNotFitError, assertLocalWindowsFit } from './local-extraction-fit'

describe('ExtractionDoesNotFitError', () => {
  it('names no on-device model and still offers a retry and a cloud provider', () => {
    const error = new ExtractionDoesNotFitError()
    expect(error.name).toBe('ExtractionDoesNotFitError')
    expect(error.message).not.toMatch(/on-device|this mac/i)
    expect(error.message).toMatch(/Retry/)
    expect(error.message).toMatch(/cloud provider/)
  })

  it('is what assertLocalWindowsFit throws for a window that exceeds the slot', () => {
    expect(() => assertLocalWindowsFit(1_000, ['x'.repeat(1_001)])).toThrow(ExtractionDoesNotFitError)
    expect(() => assertLocalWindowsFit(1_000, ['x'.repeat(1_000)])).not.toThrow()
  })
})
