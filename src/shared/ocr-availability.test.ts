import { describe, expect, it } from 'vitest'
import { ocrUnavailableCopy, resolveOcrAvailability } from './ocr-availability'

describe('OCR availability', () => {
  it('resolves win32 to the built-in Windows engine when its helper is present', () => {
    expect(resolveOcrAvailability('win32', true)).toEqual({ state: 'available', engine: 'windows' })
  })

  it('resolves win32 to unavailable/helper-missing without the helper', () => {
    expect(resolveOcrAvailability('win32', false)).toEqual({ state: 'unavailable', reason: 'helper-missing' })
  })

  it('resolves linux to unavailable/platform-unsupported', () => {
    expect(resolveOcrAvailability('linux', false)).toEqual({ state: 'unavailable', reason: 'platform-unsupported' })
  })

  it('resolves darwin to Vision when the helper is present', () => {
    expect(resolveOcrAvailability('darwin', true)).toEqual({ state: 'available', engine: 'vision' })
  })

  it('resolves darwin to unavailable/helper-missing without the helper', () => {
    expect(resolveOcrAvailability('darwin', false)).toEqual({ state: 'unavailable', reason: 'helper-missing' })
  })

  it('copy never names Windows as unsupported and never mentions a model', () => {
    const copy = ocrUnavailableCopy('platform-unsupported')
    expect(copy).toBe("On-device text reading (OCR) isn't available on this system.")
    expect(copy).not.toMatch(/model|windows/i)
    expect(ocrUnavailableCopy('helper-missing')).toBe(
      "On-device text reading (OCR) isn't installed in this copy of Métis."
    )
  })
})
