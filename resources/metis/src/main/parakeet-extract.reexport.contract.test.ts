import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

const WINDOWS_ARCHIVE_REEXPORT =
  "export { extractParakeetArchiveWindows } from './parakeet-extract'"

describe('Windows Parakeet archive extractor stays on the ASR path', () => {
  it('keeps extractParakeetArchiveWindows and re-exports it from bundled ensure', () => {
    const extractor = readModuleSource(__dirname, './parakeet-extract').text
    const ensure = readModuleSource(__dirname, './asr-bundled-ensure').text
    expect(extractor).toContain('export function extractParakeetArchiveWindows')
    expect(ensure).toContain(WINDOWS_ARCHIVE_REEXPORT)
  })
})
