import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

const index = readModuleSource(__dirname, './index').text

describe('screen OCR wiring in index', () => {
  it('passes screenOcr.read to screen preprocess and to context-grants readText', () => {
    expect(index).toContain('extractScreenText: screenOcr.read')
    expect(index).toContain('readText: screenOcr.read')
  })

  it("no longer gates the reader with process.platform === 'darwin' ? extractScreenText", () => {
    expect(index).not.toMatch(/process\.platform === 'darwin' \? extractScreenText/)
  })

  it('reads every pasted or captured frame on device before any provider sees it', () => {
    expect(index).toContain("req.mode === 'vision' && req.image")
    expect(index).toContain('ocrCapture.textOnlyAsk(req, s.redactSensitive)')
    expect(index).toContain('.then(ocrCapture.remember)')
    expect(index).not.toContain('!providerVisionOk(primary)')
    expect(index).toContain('const providerVisionOk = (_p: ProviderId): boolean => false')
  })

  it('builds the diagnostics identity from the OCR host seam, which includes screenOcr.availability()', () => {
    expect(index).toContain('identity: diagnosticsIdentity()')
    expect(readModuleSource(__dirname, './features/screen-ocr/host').text).toContain('ocr: screenOcr.availability()')
  })

  it('prepares the turn before the on-device read drops the image', () => {
    const prepare = index.indexOf('runtime.prepareTurn')
    const read = index.indexOf('ocrCapture.textOnlyAsk')
    expect(prepare).toBeGreaterThan(-1)
    expect(prepare).toBeLessThan(read)
  })
})
