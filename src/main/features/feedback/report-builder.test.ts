import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { FEEDBACK_BODY_MAX_BYTES } from '@shared/feedback-contract'
import { buildFeedbackReport, type FeedbackBuildInput, type FeedbackRedactor } from './report-builder'

const TOKEN = 'sk-abcdefghijklmnopqrstuvwxyz1234'
const redact: FeedbackRedactor = (text) => {
  const next = text.split(TOKEN).join('[redacted key]')
  return { text: next, total: next === text ? 0 : 1 }
}

function input(overrides: Partial<FeedbackBuildInput> = {}): FeedbackBuildInput {
  return {
    input: {
      draftId: '11111111-1111-4111-8111-111111111111',
      kind: 'bug',
      text: `failed ${TOKEN}`,
      includeLogs: true,
      includeScreenshot: false,
      reportId: '22222222-2222-4222-8222-222222222222',
      createdAt: '2026-11-26T18:00:00.000Z'
    },
    bundle: { entries: [] },
    mtimes: {},
    appInfo: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64' },
    osVersion: 'test-os',
    crash: { prevShutdown: 'clean', earlyDeath: false, consecutive: 0, dumps: [] },
    screenshot: null,
    ...overrides
  }
}

describe('feedback report builder', () => {
  it('scrubs the user text and keeps preview bytes equal to the payload', () => {
    const built = buildFeedbackReport(input(), redact)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.payload.text).not.toContain(TOKEN)
    expect(built.payload.text).toContain('[redacted key]')
    expect(built.body).toBe(JSON.stringify(built.payload))
    expect(built.preview.sha256).toBe(createHash('sha256').update(built.body).digest('hex'))
    expect(built.preview.text).toBe(built.payload.text)
  })

  it('drops the manifest, orders logs newest first, and caps crash logs at 5', () => {
    const entries = [
      { name: 'MANIFEST.txt', bytes: Buffer.from('secret manifest') },
      { name: 'upgrade-receipts.jsonl', bytes: Buffer.from('nope') },
      { name: 'old.log', bytes: Buffer.from('old') },
      { name: 'new.log', bytes: Buffer.from('new') },
      ...Array.from({ length: 6 }, (_, i) => ({
        name: `crash-${i}.log`,
        bytes: Buffer.from(`crash ${i}`)
      }))
    ]
    const mtimes: Record<string, number> = { 'old.log': 10, 'new.log': 50 }
    for (let i = 0; i < 6; i += 1) mtimes[`crash-${i}.log`] = i + 1
    const built = buildFeedbackReport(input({ bundle: { entries }, mtimes }), redact)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const names = built.payload.diagnostics?.files.map((file) => file.name) ?? []
    expect(names).not.toContain('MANIFEST.txt')
    expect(names).not.toContain('upgrade-receipts.jsonl')
    expect(names).not.toContain('crash-0.log')
    expect(names.filter((name) => name.startsWith('crash-'))).toHaveLength(5)
    expect(names.indexOf('new.log')).toBeLessThan(names.indexOf('old.log'))
  })

  it('tail-trims logs to 256 KB total, newest first', () => {
    const newest = Buffer.from('NEW')
    const older = Buffer.concat([Buffer.alloc(300_000, 0x41), Buffer.from('TAIL-MARKER')])
    const built = buildFeedbackReport(
      input({
        bundle: {
          entries: [
            { name: 'new.log', bytes: newest },
            { name: 'old.log', bytes: older }
          ]
        },
        mtimes: { 'new.log': 20, 'old.log': 10 }
      }),
      redact
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const files = built.payload.diagnostics?.files ?? []
    const total = files.reduce((sum, file) => sum + Buffer.byteLength(file.text, 'utf8'), 0)
    expect(total).toBeLessThanOrEqual(262144)
    expect(files[0]?.text).toBe('NEW')
    expect(files[1]?.text.endsWith('TAIL-MARKER')).toBe(true)
    expect(files[1]?.text.length).toBeLessThan(older.length)
  })

  it('omits diagnostics when logs are off and the screenshot when it is off', () => {
    const shot = { jpeg: Buffer.from('jpeg-bytes'), width: 20, height: 10 }
    const built = buildFeedbackReport(
      input({
        input: { ...input().input, includeLogs: false, includeScreenshot: false },
        bundle: { entries: [{ name: 'main.log', bytes: Buffer.from('secret log') }] },
        screenshot: shot
      }),
      redact
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.payload.diagnostics).toBeNull()
    expect(built.payload.screenshot).toBeNull()
    expect(built.preview.files).toEqual([])
    const withShot = buildFeedbackReport(
      input({
        input: { ...input().input, includeLogs: false, includeScreenshot: true, text: 'plain' },
        screenshot: shot
      }),
      redact
    )
    expect(withShot.ok).toBe(true)
    if (!withShot.ok) return
    expect(withShot.payload.screenshot?.base64).toBe(shot.jpeg.toString('base64'))
    expect(withShot.preview.screenshot).toMatchObject({ width: 20, height: 10 })
  })

  it('cuts the oldest logs before the screenshot so the body stays within the operator limit', () => {
    const quotes = '"'.repeat(262_000)
    const shot = Buffer.alloc(900 * 1024, 0x11)
    const built = buildFeedbackReport(
      input({
        input: { ...input().input, includeScreenshot: true, text: 'plain report' },
        bundle: {
          entries: [
            { name: 'new.log', bytes: Buffer.from('NEWEST-KEEP') },
            { name: 'mid.log', bytes: Buffer.from('MIDDLE-KEEP') },
            { name: 'old.log', bytes: Buffer.from(quotes) }
          ]
        },
        mtimes: { 'new.log': 50, 'mid.log': 30, 'old.log': 10 },
        screenshot: { jpeg: shot, width: 1600, height: 900 },
        appInfo: { version: '9.9.9', packaged: false, platform: 'win32', arch: 'x64' }
      }),
      redact
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(Buffer.byteLength(built.body, 'utf8')).toBeLessThanOrEqual(FEEDBACK_BODY_MAX_BYTES)
    const files = built.payload.diagnostics?.files ?? []
    expect(files.map((file) => file.name)).toEqual(['new.log', 'mid.log', 'old.log'])
    expect(files[0]?.text).toBe('NEWEST-KEEP')
    expect(files[1]?.text).toBe('MIDDLE-KEEP')
    expect(files[2]?.text.length).toBeLessThan(quotes.length)
    expect(files[2]?.text.startsWith('"')).toBe(true)
    expect(built.payload.screenshot).not.toBeNull()
    expect(built.preview.limitNote).toBe('Older logs were cut so the report can be sent.')
    expect(built.body).not.toContain('limitNote')
    expect(built.body).not.toContain('Older logs were cut')
    expect(built.preview.sha256).toBe(createHash('sha256').update(built.body).digest('hex'))
    expect(built.preview.bytes).toBe(Buffer.byteLength(built.body, 'utf8'))
    expect(built.preview.screenshot).not.toBeNull()
  })

  it('leaves a report that already fits untouched', () => {
    const built = buildFeedbackReport(
      input({
        bundle: { entries: [{ name: 'main.log', bytes: Buffer.from('short') }] },
        mtimes: { 'main.log': 1 },
        input: { ...input().input, includeScreenshot: false, text: 'plain report' }
      }),
      redact
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.payload.diagnostics?.files[0]?.text).toBe('short')
    expect(built.preview.limitNote).toBeNull()
    expect(Buffer.byteLength(built.body, 'utf8')).toBeLessThanOrEqual(FEEDBACK_BODY_MAX_BYTES)
  })

  it('refuses text that cannot be sent', () => {
    const built = buildFeedbackReport(
      input({ input: { ...input().input, text: '' } }),
      redact
    )
    expect(built.ok).toBe(false)
  })

  it('shows each attached log in the preview, with the secret already scrubbed', () => {
    const built = buildFeedbackReport(
      input({
        bundle: { entries: [{ name: 'app.log', bytes: Buffer.from(`line ${TOKEN}`) }] },
        mtimes: { 'app.log': 1 }
      }),
      redact
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.preview.files).toEqual([
      expect.objectContaining({ name: 'app.log', redactions: 1, text: 'line [redacted key]' })
    ])
    expect(JSON.stringify(built.preview)).not.toContain(TOKEN)
    expect(built.preview.text).not.toContain(TOKEN)
  })
})
