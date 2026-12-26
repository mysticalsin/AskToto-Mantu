import { describe, expect, it } from 'vitest'
import { FEEDBACK_BODY_MAX_BYTES, type FeedbackReport } from '@shared/feedback-contract'
import { fitFeedbackReportBody } from './report-builder'

function report(overrides: Partial<FeedbackReport> = {}): FeedbackReport {
  return {
    v: 1,
    reportId: '22222222-2222-4222-8222-222222222222',
    kind: 'bug',
    text: 'plain report',
    createdAt: '2026-11-26T18:00:00.000Z',
    app: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64', osVersion: 'test-os' },
    crash: null,
    diagnostics: {
      files: [
        { name: 'new.log', sha256: 'a'.repeat(64), redactions: 0, text: 'NEWEST-KEEP' },
        { name: 'old.log', sha256: 'b'.repeat(64), redactions: 1, text: 'é'.repeat(4) + 'OLD' }
      ]
    },
    screenshot: {
      mime: 'image/jpeg',
      width: 8,
      height: 8,
      base64: 'A'.repeat(FEEDBACK_BODY_MAX_BYTES)
    },
    ...overrides
  }
}

describe('feedback body fit', () => {
  it('drops the screenshot only after the oldest logs are gone, and says so', () => {
    const fitted = fitFeedbackReportBody(report())
    expect(Buffer.byteLength(JSON.stringify(fitted.payload), 'utf8')).toBeLessThanOrEqual(FEEDBACK_BODY_MAX_BYTES)
    expect(fitted.payload.diagnostics).toBeNull()
    expect(fitted.payload.screenshot).toBeNull()
    expect(fitted.logsCut).toBe(true)
    expect(fitted.screenshotDropped).toBe(true)
    expect(fitted.limitNote).toBe('Older logs were cut and the screenshot was left out so the report can be sent.')
  })

  it('keeps a valid utf-8 tail when the cut lands inside a multibyte character', () => {
    const text = `${'"'.repeat(10)}é${'"'.repeat(10)}`
    const source = report({
      diagnostics: { files: [{ name: 'old.log', sha256: 'c'.repeat(64), redactions: 0, text }] },
      screenshot: null
    })
    const size = Buffer.byteLength(JSON.stringify(source), 'utf8')
    const fitted = fitFeedbackReportBody(source, size - 11)
    const kept = fitted.payload.diagnostics?.files[0]?.text ?? ''
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.length).toBeLessThan(text.length)
    expect(kept.includes('\uFFFD')).toBe(false)
    expect([...kept].every((ch) => ch === '"' || ch === 'é')).toBe(true)
    expect(fitted.logsCut).toBe(true)
    expect(fitted.screenshotDropped).toBe(false)
    expect(fitted.limitNote).toBe('Older logs were cut so the report can be sent.')
  })

  it('cuts only the escaped bytes the send limit requires from the oldest log', () => {
    const text = '"'.repeat(200)
    const source = report({
      diagnostics: { files: [{ name: 'old.log', sha256: 'd'.repeat(64), redactions: 0, text }] },
      screenshot: null
    })
    const size = Buffer.byteLength(JSON.stringify(source), 'utf8')
    const fitted = fitFeedbackReportBody(source, size - 10)
    const kept = fitted.payload.diagnostics?.files[0]?.text ?? ''
    expect(Buffer.byteLength(JSON.stringify(fitted.payload), 'utf8')).toBeLessThanOrEqual(size - 10)
    expect(kept.length).toBeGreaterThan(text.length - 10)
    expect(kept.endsWith('"')).toBe(true)
  })

  it('keeps a tail when escaped log text is shorter than the JSON gap', () => {
    const text = '"'.repeat(20)
    const source = report({
      diagnostics: { files: [{ name: 'old.log', sha256: 'e'.repeat(64), redactions: 0, text }] },
      screenshot: null
    })
    const size = Buffer.byteLength(JSON.stringify(source), 'utf8')
    const fitted = fitFeedbackReportBody(source, size - 30)
    const kept = fitted.payload.diagnostics?.files[0]?.text ?? ''
    expect(Buffer.byteLength(JSON.stringify(fitted.payload), 'utf8')).toBeLessThanOrEqual(size - 30)
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.endsWith('"')).toBe(true)
  })

  it('does nothing when the body is already inside the limit', () => {
    const source = report({
      diagnostics: { files: [{ name: 'new.log', sha256: 'a'.repeat(64), redactions: 0, text: 'NEWEST-KEEP' }] },
      screenshot: null
    })
    const fitted = fitFeedbackReportBody(source)
    expect(fitted.logsCut).toBe(false)
    expect(fitted.screenshotDropped).toBe(false)
    expect(fitted.limitNote).toBeNull()
    expect(fitted.payload.diagnostics?.files[0]?.text).toBe('NEWEST-KEEP')
  })
})
