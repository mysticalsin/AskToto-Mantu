import { describe, expect, it } from 'vitest'
import { EXPORT_FAILED, exportResult, previewResult } from './diagnostics-result'

const file = {
  name: 'main.log',
  bytes: 8,
  sha256: 'ab',
  redactions: { total: 1 },
  text: 'boot line'
}

describe('diagnostics result normalisation', () => {
  it.each([
    ['string', 'true'],
    ['number', 1]
  ])('a %s cancelled flag does not hide the export error', (_label, cancelled) => {
    expect(exportResult({ ok: false, cancelled, error: 'disk full' })).toEqual({ ok: false, error: 'disk full' })
  })

  it.each([
    ['an array', ['not-a-path']],
    ['an object', { path: 'not-a-path' }]
  ])('a receipt whose path is %s becomes the export fallback', (_label, destination) => {
    expect(exportResult({ ok: true, receipt: { destination, exportId: 'fixture-export' } })).toEqual({
      ok: false,
      error: EXPORT_FAILED
    })
  })

  it('a truncation flag stays true only when it is the boolean true', () => {
    const hidden = previewResult({
      ok: true,
      files: [{ ...file, textTruncated: 'no' }],
      totalBytes: 8,
      totalRedactions: 1
    })
    expect(hidden.ok).toBe(true)
    if (hidden.ok) expect(hidden.files[0]?.textTruncated).toBe(false)

    const shown = previewResult({
      ok: true,
      files: [{ ...file, textTruncated: true }],
      totalBytes: 8,
      totalRedactions: 1
    })
    expect(shown.ok).toBe(true)
    if (shown.ok) expect(shown.files[0]?.textTruncated).toBe(true)
  })
})
