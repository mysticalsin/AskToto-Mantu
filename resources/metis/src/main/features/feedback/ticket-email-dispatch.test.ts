import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedbackReport } from '@shared/feedback-contract'
import {
  FEEDBACK_TICKET_SCHEMA,
  MAX_MAILTO_URL_CHARS,
  dispatchFeedbackTicketAndEmail,
  ticketIdFromReportId
} from './ticket-email-dispatch'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

function sampleReport(overrides: Partial<FeedbackReport> = {}): FeedbackReport {
  return {
    v: 1,
    reportId: 'a1b2c3d4-1111-4111-8111-111111111111',
    kind: 'bug',
    text: 'Audio capture stalled after sleep.\nSecond line with details.',
    createdAt: '2026-11-30T15:00:00.000Z',
    app: { version: '2.20.0', packaged: true, platform: 'darwin', arch: 'arm64', osVersion: '15.2' },
    crash: {
      prevShutdown: 'unclean',
      earlyDeath: false,
      consecutive: 1,
      crashLogs: 1,
      dumps: []
    },
    diagnostics: {
      files: [
        {
          name: 'main.log',
          sha256: 'a'.repeat(64),
          redactions: 2,
          text: 'info boot complete\nerror audio device detached'
        }
      ]
    },
    screenshot: {
      mime: 'image/jpeg',
      width: 640,
      height: 480,
      base64: Buffer.from('fake-jpeg-bytes').toString('base64')
    },
    ...overrides
  }
}

describe('dispatchFeedbackTicketAndEmail', () => {
  it('writes ticket JSON, redacted bundle directory, screenshot, and opens bounded mailto to canonical recipients', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-ticket-dispatch-'))
    dirs.push(root)
    const userDataPath = join(root, 'userData')
    const downloadsPath = join(root, 'Downloads')
    const openExternal = vi.fn(async () => undefined)
    const report = sampleReport()
    const rawReportJson = JSON.stringify(report)

    const result = await dispatchFeedbackTicketAndEmail(report, rawReportJson, {
      userDataPath,
      downloadsPath,
      openExternal
    })

    expect(result.ok).toBe(true)
    expect(result.ticketId).toBe('MFB-A1B2C3D4')
    expect(ticketIdFromReportId(report.reportId)).toBe('MFB-A1B2C3D4')

    const savedTicket = JSON.parse(await readFile(result.ticketPath, 'utf8'))
    expect(savedTicket).toMatchObject({
      schema: FEEDBACK_TICKET_SCHEMA,
      ticketId: 'MFB-A1B2C3D4',
      reportId: report.reportId,
      kind: 'bug',
      status: 'pending_approval',
      recipients: ['twalteur@amaris.com', 'tberbessou@mantu.com'],
      summary: 'Audio capture stalled after sleep.',
      diagnosticsCount: 1,
      bundleDir: join(downloadsPath, 'Metis-Ticket-MFB-A1B2C3D4'),
      agentSpec: {
        targetTag: 'metis-factory',
        mode: 'fix-bug',
        approveHint: 'node scripts/feedback/approve-ticket.mjs --approve MFB-A1B2C3D4'
      }
    })

    expect(await readFile(join(result.bundleDir, 'report.json'), 'utf8')).toBe(rawReportJson)
    const diagLog = await readFile(join(result.bundleDir, 'diagnostics.log'), 'utf8')
    expect(diagLog).toContain('=== main.log')
    expect(diagLog).toContain('error audio device detached')
    const shot = await readFile(join(result.bundleDir, 'screenshot.jpg'))
    expect(shot.toString('utf8')).toBe('fake-jpeg-bytes')
    await expect(stat(join(result.bundleDir, 'ticket.json'))).resolves.toBeTruthy()

    expect(openExternal).toHaveBeenCalledOnce()
    const url = openExternal.mock.calls[0]?.[0] as string
    expect(url).toBe(result.mailtoUrl)
    expect(url.startsWith('mailto:twalteur@amaris.com,tberbessou@mantu.com?subject=')).toBe(true)
    expect(url.length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    const decoded = decodeURIComponent(url)
    expect(decoded).toContain('[Métis Ticket MFB-A1B2C3D4]')
    expect(decoded).toContain('Bug Report')
    expect(decoded).toContain('Audio capture stalled after sleep.')
    expect(decoded).toContain('error audio device detached')
    expect(decoded).toContain('approve-ticket.mjs --approve MFB-A1B2C3D4')
  })

  it('sets agentSpec.mode to build-feature for feature suggestions and caps long mailto URLs <= 1900 chars', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-ticket-feature-'))
    dirs.push(root)
    const openExternal = vi.fn(async () => {
      throw new Error('mail client unavailable')
    })
    const report = sampleReport({
      reportId: 'deadbeef-2222-4222-8222-222222222222',
      kind: 'feature',
      text: 'Add Slack thread export. ' + 'x'.repeat(3500),
      screenshot: null,
      diagnostics: {
        files: [{ name: 'main.log', sha256: 'b'.repeat(64), redactions: 0, text: 'log '.repeat(500) }]
      }
    })

    const result = await dispatchFeedbackTicketAndEmail(report, JSON.stringify(report), {
      userDataPath: join(root, 'userData'),
      downloadsPath: join(root, 'Downloads'),
      openExternal
    })

    expect(result.ok).toBe(true)
    expect(result.ticket.agentSpec.mode).toBe('build-feature')
    expect(result.mailtoUrl.length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    expect(openExternal).toHaveBeenCalledOnce()
  })
})
