import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'

const source = readModuleSource(__dirname, './AudioTab').text

describe('AudioTab OCR availability copy', () => {
  // Windows reads screen text with its built-in OCR (src/main/features/screen-ocr/win-ocr.ts), so the Windows
  // fallback branch must not claim that on-device text reading is missing.
  it('the Windows fallback branch no longer says OCR is unavailable', () => {
    expect(source).not.toContain("ocrUnavailableCopy('platform-unsupported')")
    expect(source).toContain("Métis can't tell when you switch windows. Screen asks capture live instead.")
  })
})
