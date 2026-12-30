import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedbackReport } from '@shared/feedback-contract'
import {
  FEEDBACK_TICKET_SCHEMA,
  MAX_MAILTO_URL_CHARS,
  MAX_OUTLOOK_WEB_URL_CHARS,
  OUTLOOK_WEB_COMPOSE_BASE,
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
  it('writes ticket JSON, redacted bundle, RFC-5322 .eml draft, and opens prefilled Outlook Web compose', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-ticket-dispatch-'))
    dirs.push(root)
    const userDataPath = join(root, 'userData')
    const downloadsPath = join(root, 'Downloads')
    const openExternal = vi.fn(async (_url: string) => undefined)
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
    const diagLog = await readFile(result.diagnosticsLogPath, 'utf8')
    expect(result.attachedLogName).toBe('Metis-Diagnostics-MFB-A1B2C3D4.log')
    expect(result.attachedLogFiles).toBe(1)
    expect(result.attachedLogBytes).toBeGreaterThan(100)
    expect(diagLog).toContain('Metis Support Diagnostics Log')
    expect(diagLog).toContain('=== main.log')
    expect(diagLog).toContain('error audio device detached')
    const shot = await readFile(join(result.bundleDir, 'screenshot.jpg'))
    expect(shot.toString('utf8')).toBe('fake-jpeg-bytes')
    await expect(stat(join(result.bundleDir, 'ticket.json'))).resolves.toBeTruthy()

    const eml = await readFile(result.emlPath, 'utf8')
    expect(eml).toContain('To: twalteur@amaris.com, tberbessou@mantu.com')
    expect(eml).toContain('Subject: [Metis Ticket MFB-A1B2C3D4] Bug Report: Audio capture stalled after sleep.')
    expect(eml).toContain('X-Unsent: 1')
    expect(eml).toContain('filename="Metis-Diagnostics-MFB-A1B2C3D4.log"')
    expect(eml).toContain('filename="ticket.json"')
    expect(eml).toContain('filename="screenshot.jpg"')
    const ticketPartMatch = eml.match(/filename="ticket\.json"[\s\S]*?\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/)
    expect(ticketPartMatch).toBeTruthy()
    const attachedTicketJson = Buffer.from((ticketPartMatch?.[1] ?? '').replace(/\s+/g, ''), 'base64').toString('utf8')
    expect(attachedTicketJson).toContain('"bundleDir": "Downloads/Metis-Ticket-MFB-A1B2C3D4"')
    expect(attachedTicketJson).not.toContain(root)

    expect(openExternal).toHaveBeenCalledOnce()
    const url = String(openExternal.mock.calls[0]?.[0] ?? '')
    expect(url).toBe(result.outlookWebUrl)
    expect(url.startsWith(`${OUTLOOK_WEB_COMPOSE_BASE}?to=`)).toBe(true)
    expect(url.length).toBeLessThanOrEqual(MAX_OUTLOOK_WEB_URL_CHARS)
    const parsed = new URL(url)
    expect(parsed.searchParams.get('to')).toBe('twalteur@amaris.com,tberbessou@mantu.com')
    expect(parsed.searchParams.get('subject')).toContain('[Metis Ticket MFB-A1B2C3D4]')
    expect(parsed.searchParams.get('body')).toContain('Audio capture stalled after sleep.')
    expect(parsed.searchParams.get('body')).toContain('error audio device detached')
    expect(parsed.searchParams.get('body')).not.toContain(root)

    expect(result.mailtoUrl.startsWith('mailto:twalteur@amaris.com,tberbessou@mantu.com?subject=')).toBe(true)
    expect(result.mailtoUrl.length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    const decodedMailto = decodeURIComponent(result.mailtoUrl)
    expect(decodedMailto).toContain('[Metis Ticket MFB-A1B2C3D4]')
    expect(decodedMailto).toContain('approve-ticket.mjs --approve MFB-A1B2C3D4')
    expect(decodedMailto).not.toContain(root)

    expect(result.copyText).toContain('To: twalteur@amaris.com, tberbessou@mantu.com')
    expect(result.copyText).toContain('[Metis Ticket MFB-A1B2C3D4]')
    expect(result.copyText).toContain('Audio capture stalled after sleep.')
    expect(result.copyText).not.toContain(root)
  })

  it('sets agentSpec.mode to build-feature for feature suggestions and caps long URLs <= 1900 chars', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-ticket-feature-'))
    dirs.push(root)
    const openExternal = vi.fn(async () => {
      throw new Error('browser unavailable')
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
    expect(result.delivery).toBe('outlook-web')
    expect(result.ticket.agentSpec.mode).toBe('build-feature')
    expect(result.mailtoUrl.length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    expect(result.outlookWebUrl.length).toBeLessThanOrEqual(MAX_OUTLOOK_WEB_URL_CHARS)
    expect(openExternal).toHaveBeenCalledOnce()
  })

  it('opens the .eml draft directly in desktop Outlook with the log file attached when available', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-ticket-outlook-eml-'))
    dirs.push(root)
    const openExternal = vi.fn(async (_url: string) => undefined)
    const openEmlDraft = vi.fn(async () => true)
    const revealLogFile = vi.fn()
    const report = sampleReport()

    const result = await dispatchFeedbackTicketAndEmail(report, JSON.stringify(report), {
      userDataPath: join(root, 'userData'),
      downloadsPath: join(root, 'Downloads'),
      openExternal,
      openEmlDraft,
      revealLogFile
    })

    expect(result.ok).toBe(true)
    expect(result.delivery).toBe('outlook-desktop-eml')
    expect(openEmlDraft).toHaveBeenCalledWith(result.emlPath)
    expect(openExternal).not.toHaveBeenCalled()
    expect(revealLogFile).not.toHaveBeenCalled()
  })

  it('keeps the ticket folder and opens no mail when no draft is wanted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-ticket-no-draft-'))
    dirs.push(root)
    const openExternal = vi.fn(async (_url: string) => undefined)
    const openEmlDraft = vi.fn(async () => true)
    const revealLogFile = vi.fn()
    const report = sampleReport()

    const result = await dispatchFeedbackTicketAndEmail(
      report,
      JSON.stringify(report),
      {
        userDataPath: join(root, 'userData'),
        downloadsPath: join(root, 'Downloads'),
        openExternal,
        openEmlDraft,
        revealLogFile
      },
      null,
      false
    )

    expect((await stat(result.diagnosticsLogPath)).isFile()).toBe(true)
    expect(openEmlDraft).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
    expect(revealLogFile).not.toHaveBeenCalled()
  })

  describe('diagnostics zip', () => {
    const ZIP_NAME = 'diagnostics-MFB-A1B2C3D4.zip'
    const zipBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('zip-body-'.repeat(60))])

    function partAfter(eml: string, header: string): string {
      const at = eml.indexOf(header)
      expect(at).toBeGreaterThan(-1)
      const match = eml.slice(at).match(/\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/)
      return (match?.[1] ?? '').replace(/\s+/g, '')
    }

    it('PLATFORM-AC-35: saves the zip in the ticket folder and attaches it to the .eml as application/zip base64', async () => {
      const root = await mkdtemp(join(tmpdir(), 'metis-ticket-zip-'))
      dirs.push(root)
      const report = sampleReport()
      const result = await dispatchFeedbackTicketAndEmail(
        report,
        JSON.stringify(report),
        {
          userDataPath: join(root, 'userData'),
          downloadsPath: join(root, 'Downloads'),
          openExternal: vi.fn(async () => undefined)
        },
        zipBytes
      )
      expect(result.attachedZipName).toBe(ZIP_NAME)
      expect(result.attachedZipBytes).toBe(zipBytes.length)
      expect((await readFile(join(result.bundleDir, ZIP_NAME))).equals(zipBytes)).toBe(true)
      expect(await readFile(join(result.bundleDir, 'diagnostics.log'), 'utf8')).toContain('=== main.log')
      const eml = await readFile(result.emlPath, 'utf8')
      expect(eml).toContain(`Content-Type: application/zip; name="${ZIP_NAME}"`)
      expect(eml).toContain(`Content-Disposition: attachment; filename="${ZIP_NAME}"`)
      expect(eml).toContain('filename="Metis-Diagnostics-MFB-A1B2C3D4.log"')
      expect(eml).toContain('filename="ticket.json"')
      const attached = Buffer.from(partAfter(eml, `filename="${ZIP_NAME}"`), 'base64')
      expect(attached.equals(zipBytes)).toBe(true)
      const body = Buffer.from(partAfter(eml, 'Content-Type: text/plain; charset="utf-8"'), 'base64').toString('utf8')
      expect(body).toContain(ZIP_NAME)
    })

    it('PLATFORM-AC-35: adds no zip, no zip line and no zip file when logs are off', async () => {
      const root = await mkdtemp(join(tmpdir(), 'metis-ticket-nozip-'))
      dirs.push(root)
      const report = sampleReport({ diagnostics: null })
      const result = await dispatchFeedbackTicketAndEmail(report, JSON.stringify(report), {
        userDataPath: join(root, 'userData'),
        downloadsPath: join(root, 'Downloads'),
        openExternal: vi.fn(async () => undefined)
      })
      expect(result.attachedZipName).toBeUndefined()
      expect(result.attachedZipBytes).toBeUndefined()
      await expect(stat(join(result.bundleDir, ZIP_NAME))).rejects.toThrow()
      const eml = await readFile(result.emlPath, 'utf8')
      expect(eml).not.toContain('application/zip')
      expect(eml).not.toContain(ZIP_NAME)
      expect(result.mailtoUrl).not.toContain('zip')
      expect(decodeURIComponent(result.outlookWebUrl)).not.toContain(ZIP_NAME)
    })

    it('PLATFORM-AC-35: the Outlook Web and mailto fallbacks name the zip to attach and reveal it in the folder', async () => {
      const root = await mkdtemp(join(tmpdir(), 'metis-ticket-webzip-'))
      dirs.push(root)
      const openExternal = vi.fn(async (_url: string) => undefined)
      const revealLogFile = vi.fn()
      const report = sampleReport()
      const result = await dispatchFeedbackTicketAndEmail(
        report,
        JSON.stringify(report),
        {
          userDataPath: join(root, 'userData'),
          downloadsPath: join(root, 'Downloads'),
          openExternal,
          openEmlDraft: async () => false,
          revealLogFile
        },
        zipBytes
      )
      expect(result.delivery).toBe('outlook-web')
      expect(decodeURIComponent(result.outlookWebUrl)).toContain(ZIP_NAME)
      expect(decodeURIComponent(result.mailtoUrl)).toContain(ZIP_NAME)
      expect(result.copyText).toContain(ZIP_NAME)
      expect(revealLogFile).toHaveBeenCalledWith(join(result.bundleDir, ZIP_NAME))
    })

    it('PLATFORM-AC-35: a long report still names the zip inside the URL length limits', async () => {
      const root = await mkdtemp(join(tmpdir(), 'metis-ticket-longzip-'))
      dirs.push(root)
      const report = sampleReport({ text: 'Crash while recording. ' + 'x'.repeat(3500) })
      const result = await dispatchFeedbackTicketAndEmail(
        report,
        JSON.stringify(report),
        {
          userDataPath: join(root, 'userData'),
          downloadsPath: join(root, 'Downloads'),
          openExternal: vi.fn(async () => undefined)
        },
        zipBytes
      )
      expect(result.mailtoUrl.length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
      expect(result.outlookWebUrl.length).toBeLessThanOrEqual(MAX_OUTLOOK_WEB_URL_CHARS)
      expect(decodeURIComponent(result.mailtoUrl)).toContain(ZIP_NAME)
      expect(decodeURIComponent(result.outlookWebUrl)).toContain(ZIP_NAME)
    })

    it('PLATFORM-AC-35: a zip that cannot be written to the folder still produces the .eml with the zip embedded', async () => {
      const root = await mkdtemp(join(tmpdir(), 'metis-ticket-zipfail-'))
      dirs.push(root)
      const downloadsPath = join(root, 'Downloads')
      // A directory where the zip file belongs makes the write fail.
      await mkdir(join(downloadsPath, 'Metis-Ticket-MFB-A1B2C3D4', ZIP_NAME), { recursive: true })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const revealLogFile = vi.fn()
      const report = sampleReport()
      const result = await dispatchFeedbackTicketAndEmail(
        report,
        JSON.stringify(report),
        {
          userDataPath: join(root, 'userData'),
          downloadsPath,
          openExternal: vi.fn(async () => undefined),
          openEmlDraft: async () => false,
          revealLogFile
        },
        zipBytes
      )
      warn.mockRestore()
      expect(result.ok).toBe(true)
      const eml = await readFile(result.emlPath, 'utf8')
      expect(Buffer.from(partAfter(eml, `filename="${ZIP_NAME}"`), 'base64').equals(zipBytes)).toBe(true)
      await expect(stat(join(result.bundleDir, 'ticket.json'))).resolves.toBeTruthy()
      expect(await readFile(join(result.bundleDir, 'diagnostics.log'), 'utf8')).toContain('=== main.log')
      expect(decodeURIComponent(result.mailtoUrl)).not.toContain(ZIP_NAME)
      expect(revealLogFile).toHaveBeenCalledWith(result.diagnosticsLogPath)
    })
  })
})
