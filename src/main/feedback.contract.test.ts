import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { FeedbackDraftInputSchema } from '@shared/feedback-ipc'
import { redactDiagnosticsText } from './features/export/diagnostics-redaction'
import { buildFeedbackReport, type FeedbackRedactor } from './features/feedback/report-builder'
import { readModuleSource } from '../test-helpers/module-source'

const TOKEN = 'sk-abcdefghijklmnopqrstuvwxyz1234'
const EMAIL = 'ada.example@example.com'
const TRANSCRIPT = 'fictitious meeting words about the river'
const TITLE = 'fictitious title zebra'
const redact: FeedbackRedactor = (text) => {
  const result = redactDiagnosticsText(text)
  return { text: result.text, total: result.total }
}

describe('feedback builder redaction', () => {
  it('scrubs tokens, emails, home paths and content keys from the payload', () => {
    const log = [
      `info ${TOKEN}`,
      `user ${EMAIL} opened /Users/someone/notes`,
      String.raw`win C:\Users\someone\notes`,
      `{"transcript":"${TRANSCRIPT}","title":"${TITLE}"}`
    ].join('\n')
    const built = buildFeedbackReport(
      {
        input: {
          draftId: '11111111-1111-4111-8111-111111111111',
          kind: 'bug',
          text: `failed ${TOKEN}`,
          includeLogs: true,
          includeScreenshot: false,
          reportId: '22222222-2222-4222-8222-222222222222',
          createdAt: '2026-11-26T18:00:00.000Z'
        },
        bundle: { entries: [{ name: 'main.log', bytes: Buffer.from(log) }] },
        mtimes: { 'main.log': 10 },
        appInfo: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64' },
        osVersion: 'test-os',
        crash: { prevShutdown: 'unclean', earlyDeath: false, consecutive: 1, dumps: [] },
        screenshot: null
      },
      redact
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const blob = built.body
    for (const secret of [TOKEN, EMAIL, '/Users/someone', String.raw`Users\someone`, TRANSCRIPT, TITLE]) {
      expect(blob).not.toContain(secret)
    }
    expect(blob).toContain('[redacted key]')
    expect(blob).toContain('[redacted email]')
    expect(blob).toContain('[user]')
    expect(blob).toContain('[redacted content]')
    expect(built.preview.sha256).toBe(createHash('sha256').update(blob).digest('hex'))
    expect(built.payload.diagnostics).not.toBeNull()
  })
})

describe('feedback IPC contract', () => {
  const ipc = readModuleSource(__dirname, './ipc/feedback-ipc').text
  const support = readModuleSource(__dirname, './lifecycle/support-wiring').text
  const index = readModuleSource(__dirname, './index').text
  const logger = readModuleSource(__dirname, './logger').text
  const preload = readModuleSource(__dirname, '../preload/feature-apis').text
  const draft = readModuleSource(__dirname, '../shared/feedback-ipc').text
  const transport = readModuleSource(__dirname, './features/feedback/transport').text

  it('gates every handler with the sender check and auth', () => {
    const handles = [...ipc.matchAll(/ipcMain\.handle\(/g)]
    expect(handles.length).toBe(7)
    for (const handle of handles) {
      const body = ipc.slice(handle.index ?? 0, (handle.index ?? 0) + 500)
      expect(body).toMatch(/assertMainWindow\(e\)/)
      expect(body).toMatch(/requireAuth\(\)/)
    }
  })

  it('does not let the renderer supply a path, url or bytes', () => {
    const start = draft.indexOf('export interface FeedbackDraftInput')
    const end = draft.indexOf('}', start)
    const body = draft.slice(start, end)
    expect(body).not.toMatch(/\bpath\b/i)
    expect(body).not.toMatch(/\burl\b/i)
    expect(body).not.toMatch(/\bbytes\b/i)
    const parsed = FeedbackDraftInputSchema.safeParse({
      draftId: '11111111-1111-4111-8111-111111111111',
      kind: 'bug',
      text: 'hi',
      includeLogs: true,
      includeScreenshot: false,
      path: '/tmp/secret'
    })
    expect(parsed.success).toBe(false)
  })

  it('does not read meetings, the brain, or settings', () => {
    const specs = [
      './ipc/feedback-ipc',
      './features/feedback/report-builder',
      './features/feedback/crash-offer',
      './features/feedback/screenshot',
      './features/feedback/outbox',
      './features/feedback/transport',
      './lifecycle/support-wiring'
    ]
    for (const spec of specs) {
      const text = readModuleSource(__dirname, spec).text
      expect(text).not.toMatch(/resolveMeetingsFolder/)
      expect(text).not.toMatch(/brainDir\(/)
      expect(text).not.toMatch(/'settings\.json'/)
      expect(text).not.toMatch(/readSavedFile/)
    }
  })

  it('wires the tray item, both audits, and the existing export registration', () => {
    expect(index).toMatch(/Report a problem…/)
    expect(index).toMatch(/openFeedbackReporter\(/)
    expect(index).toMatch(/registerSupportIpc\(/)
    expect(support).toMatch(/registerExportIpc\(/)
    expect(support).toMatch(/registerFeedbackIpc\(/)
    expect(logger).toMatch(/\| 'feedback\.send'/)
    expect(logger).toMatch(/\| 'feedback\.save'/)
    expect(preload).toMatch(/createFeedbackPreloadApi/)
    expect(transport).toMatch(/\/v1\/feedback/)
    expect(transport).not.toMatch(/https?:\/\//)
    expect(ipc).toMatch(/redactDiagnosticsText/)
    expect(support).toMatch(/encryptSecret/)
    expect(support).toMatch(/decryptSecret/)
    expect(support).toMatch(/60_000/)
    expect(support).toMatch(/feedback\.drain\(\)/)
    expect(index).toMatch(/drainFeedbackOnHeartbeat\(/)
    expect(support).toMatch(/function drainFeedbackOnHeartbeat/)
  })

  it('gates the crash offer on Listen and dictation before the scan and again before it is shown', () => {
    const start = index.indexOf('registerSupportIpc(')
    expect(start).toBeGreaterThan(-1)
    const wired = index.slice(start, start + 800)
    expect(wired).toMatch(/captureActive:\s*\(\)\s*=>\s*captureActiveForWindowRestart\(\)/)
    expect(wired).toMatch(/voiceActions\?\.dictationActive\(\)\s*===\s*true/)
    const voice = readModuleSource(__dirname, './voice/voice-actions-runtime').text
    expect(voice).toMatch(/dictationActive:\s*\(\)\s*=>\s*dictation\.active\(\)/)
    expect(support).toMatch(/captureActive:\s*deps\.captureActive/)
    const offer = ipc.slice(ipc.indexOf('FEEDBACK_IPC.crashOffer'), ipc.indexOf('FEEDBACK_IPC.crashAck'))
    const authAt = offer.indexOf('requireAuth')
    const activeAt = offer.indexOf('captureActive')
    const crashAt = offer.indexOf('crashOffer(')
    expect(authAt).toBeGreaterThan(-1)
    expect(activeAt).toBeGreaterThan(authAt)
    expect(crashAt).toBeGreaterThan(activeAt)
    const afterScan = offer.slice(crashAt)
    const secondGate = afterScan.indexOf('captureIsActive(deps.captureActive)')
    const shownAt = afterScan.indexOf("kind: 'crash'")
    expect(secondGate).toBeGreaterThan(-1)
    expect(shownAt).toBeGreaterThan(secondGate)
    expect(offer).not.toMatch(/writeCrashAck/)
  })
})
