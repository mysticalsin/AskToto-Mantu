import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_BODY_MAX_BYTES,
  FEEDBACK_DUMPS_MAX,
  FEEDBACK_FILE_NAME,
  FEEDBACK_LOGS_MAX_BYTES,
  FEEDBACK_SCREENSHOT_MAX_BYTES,
  FEEDBACK_TEXT_MAX_CHARS,
  FeedbackReportV1,
  type FeedbackReport
} from './feedback-contract'

const SHA = 'ab'.repeat(32)

function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: FeedbackReport = {
    v: 1,
    reportId: '11111111-1111-4111-8111-111111111111',
    kind: 'bug',
    text: 'The overlay froze after a click.',
    createdAt: '2026-11-26T18:00:00.000Z',
    app: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64', osVersion: 'test-os' },
    crash: null,
    diagnostics: {
      files: [{ name: 'main.log', sha256: SHA, redactions: 1, text: 'line' }]
    },
    screenshot: null
  }
  return { ...base, ...overrides }
}

describe('feedback wire contract', () => {
  it('parses a valid fixture', () => {
    expect(FeedbackReportV1.parse(report())).toMatchObject({ v: 1, kind: 'bug' })
  })

  it('pins the plan limits', () => {
    expect(FEEDBACK_TEXT_MAX_CHARS).toBe(4000)
    expect(FEEDBACK_LOGS_MAX_BYTES).toBe(262144)
    expect(FEEDBACK_SCREENSHOT_MAX_BYTES).toBe(900 * 1024)
    expect(FEEDBACK_DUMPS_MAX).toBe(5)
    expect(FEEDBACK_BODY_MAX_BYTES).toBe(1_600_000)
    expect(FEEDBACK_FILE_NAME.test('crash-1.log')).toBe(true)
    expect(FEEDBACK_FILE_NAME.test('boot-incomplete.json')).toBe(true)
  })

  it('rejects an unknown key', () => {
    expect(FeedbackReportV1.safeParse(report({ extra: true })).success).toBe(false)
  })

  it('rejects oversize text', () => {
    expect(FeedbackReportV1.safeParse(report({ text: 'x'.repeat(4001) })).success).toBe(false)
  })

  it('rejects 6 dumps', () => {
    const dumps = Array.from({ length: 6 }, (_, i) => ({
      name: `dump-${i}.dmp`,
      bytes: 10,
      mtime: '2026-11-26T18:00:00.000Z'
    }))
    const crash = { prevShutdown: 'unclean', earlyDeath: false, consecutive: 0, crashLogs: 0, dumps }
    expect(FeedbackReportV1.safeParse(report({ crash })).success).toBe(false)
  })

  it('rejects a bad file name', () => {
    const diagnostics = { files: [{ name: 'has space.log', sha256: SHA, redactions: 0, text: 'x' }] }
    expect(FeedbackReportV1.safeParse(report({ diagnostics })).success).toBe(false)
    expect(FEEDBACK_FILE_NAME.test('nested/name.log')).toBe(false)
  })

  it('rejects one log over 256 KB and a sum over 256 KB', () => {
    const one = { files: [{ name: 'main.log', sha256: SHA, redactions: 0, text: 'x'.repeat(262145) }] }
    expect(FeedbackReportV1.safeParse(report({ diagnostics: one })).success).toBe(false)
    const part = 'y'.repeat(200_000)
    const two = {
      files: [
        { name: 'a.log', sha256: SHA, redactions: 0, text: part },
        { name: 'b.log', sha256: SHA, redactions: 0, text: part }
      ]
    }
    expect(FeedbackReportV1.safeParse(report({ diagnostics: two })).success).toBe(false)
  })

  it('rejects an empty text and a non-v4 id', () => {
    expect(FeedbackReportV1.safeParse(report({ text: '' })).success).toBe(false)
    expect(FeedbackReportV1.safeParse(report({ reportId: '11111111-1111-3111-8111-111111111111' })).success).toBe(false)
  })
})
