import { describe, expect, it, vi } from 'vitest'
import { createScreenOcr } from './engine'

describe('screen OCR engine selection', () => {
  it('win32: read is the Windows reader and the mac extract is never called', () => {
    const extract = vi.fn(async () => 'text')
    const windowsRead = async (): Promise<string | null> => null
    const ocr = createScreenOcr({
      platform: 'win32',
      helperPresent: () => true,
      extract,
      windowsHelperPresent: () => true,
      windowsRead
    })
    expect(ocr.read).toBe(windowsRead)
    expect(extract).not.toHaveBeenCalled()
  })

  it('win32: availability follows the Windows helper, not the mac one', () => {
    let present = true
    const ocr = createScreenOcr({
      platform: 'win32',
      helperPresent: () => false,
      extract: async () => null,
      windowsHelperPresent: () => present,
      windowsRead: async () => null
    })
    expect(ocr.availability()).toEqual({ state: 'available', engine: 'windows' })
    present = false
    expect(ocr.availability()).toEqual({ state: 'unavailable', reason: 'helper-missing' })
  })

  it('win32 without a Windows reader exposes no read and reports the helper missing', () => {
    const ocr = createScreenOcr({ platform: 'win32', helperPresent: () => true, extract: async () => null })
    expect(ocr.read).toBeUndefined()
    expect(ocr.availability()).toEqual({ state: 'unavailable', reason: 'helper-missing' })
  })

  it('darwin: read is the injected extract (same reference)', () => {
    const extract = async (): Promise<string | null> => null
    const ocr = createScreenOcr({ platform: 'darwin', helperPresent: () => true, extract })
    expect(ocr.read).toBe(extract)
  })

  it('darwin: availability follows helperPresent on each call', () => {
    let present = true
    const ocr = createScreenOcr({ platform: 'darwin', helperPresent: () => present, extract: async () => null })
    expect(ocr.availability()).toEqual({ state: 'available', engine: 'vision' })
    present = false
    expect(ocr.availability()).toEqual({ state: 'unavailable', reason: 'helper-missing' })
  })

  it('linux: no reader at all', () => {
    const ocr = createScreenOcr({ platform: 'linux', helperPresent: () => true, extract: async () => null })
    expect(ocr.read).toBeUndefined()
    expect(ocr.availability()).toEqual({ state: 'unavailable', reason: 'platform-unsupported' })
  })
})
