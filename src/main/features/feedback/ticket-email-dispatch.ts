/**
 * Local ticket materialization + redacted diagnostics bundle + mailto handoff for feedback reports.
 * Never reads meetings, the brain store, or settings; operates strictly on the already-redacted
 * FeedbackReport payload and raw JSON produced by report-builder.ts.
 */
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FeedbackReport } from '@shared/feedback-contract'
import {
  DEFAULT_FEEDBACK_EMAIL_CSV,
  DEFAULT_FEEDBACK_RECIPIENTS,
  parseFeedbackRecipients
} from '@shared/feedback-recipients'
import { diagnosticsZipName } from '@shared/feedback-ipc'

export const FEEDBACK_TICKET_SCHEMA = 'metis.feedback.ticket.v1'
export const FEEDBACK_TICKETS_DIR = 'feedback-tickets'
export const MAX_MAILTO_URL_CHARS = 1900
export const MAX_OUTLOOK_WEB_URL_CHARS = 1900
export const OUTLOOK_WEB_COMPOSE_BASE = 'https://outlook.office.com/mail/deeplink/compose'

const SUMMARY_MAX_CHARS = 120
const LOG_EXCERPT_MAX_CHARS = 500

export type FeedbackTicketStatus = 'pending_approval' | 'approved_for_agent' | 'rejected'

export interface FeedbackTicketV1 {
  schema: typeof FEEDBACK_TICKET_SCHEMA
  ticketId: string
  reportId: string
  kind: FeedbackReport['kind']
  status: FeedbackTicketStatus
  recipients: string[]
  createdAt: string
  summary: string
  description: string
  app: FeedbackReport['app']
  crash: FeedbackReport['crash']
  diagnosticsCount: number
  bundleDir: string
  agentSpec: {
    targetTag: 'metis-factory'
    mode: 'build-feature' | 'fix-bug'
    approveHint: string
  }
  approvedAt?: string
  approvedBy?: string
  agentTaskPath?: string
}

export interface TicketEmailDispatchDeps {
  userDataPath: string
  downloadsPath: string
  openExternal: (url: string) => Promise<unknown>
  /** Opens the RFC-5322 .eml draft in a desktop mail client (e.g. Microsoft Outlook) with logs already attached. */
  openEmlDraft?: (emlPath: string) => Promise<boolean>
  /** Highlights the log file in Finder/Explorer when falling back to browser compose. */
  revealLogFile?: (logPath: string) => void
  recipients?: string[]
}

export interface TicketEmailDispatchResult {
  ok: true
  ticketId: string
  ticketPath: string
  bundleDir: string
  emlPath: string
  diagnosticsLogPath: string
  attachedLogName: string
  attachedLogFiles: number
  attachedLogBytes: number
  attachedZipName?: string
  attachedZipBytes?: number
  delivery: 'outlook-desktop-eml' | 'outlook-web'
  mailtoUrl: string
  outlookWebUrl: string
  copyText: string
  ticket: FeedbackTicketV1
}

export function ticketIdFromReportId(reportId: string): string {
  const clean = reportId
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 8)
    .toUpperCase()
  return `MFB-${clean.padEnd(8, '0')}`
}

export function firstLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const head = lines[0] ?? 'Feedback report'
  return head.length > SUMMARY_MAX_CHARS ? `${head.slice(0, SUMMARY_MAX_CHARS - 3)}...` : head
}

function kindLabel(kind: FeedbackReport['kind']): string {
  if (kind === 'crash') return 'Crash Report'
  if (kind === 'feature') return 'Feature Suggestion'
  if (kind === 'feedback') return 'Feedback'
  return 'Bug Report'
}

function resolveRecipients(explicit?: string[]): string[] {
  if (!explicit || explicit.length === 0) return [...DEFAULT_FEEDBACK_RECIPIENTS]
  const parsed = parseFeedbackRecipients(explicit.join(','))
  return parsed.length > 0 ? parsed : [...DEFAULT_FEEDBACK_RECIPIENTS]
}

function formatDiagnosticsLog(ticket: FeedbackTicketV1, report: FeedbackReport): string {
  const header = [
    `Metis Support Diagnostics Log`,
    `Ticket: ${ticket.ticketId} (${kindLabel(ticket.kind)})`,
    `Created: ${ticket.createdAt}`,
    `App: Metis ${ticket.app.version} (${ticket.app.platform}/${ticket.app.arch}, OS ${ticket.app.osVersion}, packaged=${ticket.app.packaged})`,
    crashSummaryLine(ticket.crash),
    `Recipients: ${ticket.recipients.join(', ')}`,
    `Summary: ${ticket.summary}`,
    '',
    '=== Report Description ===',
    ticket.description,
    ''
  ].join('\n')

  const files = report.diagnostics?.files ?? []
  if (files.length === 0) return `${header}\nNo diagnostic log files attached.\n`
  return (
    header +
    '\n' +
    files
      .map((file) => `=== ${file.name} (redactions: ${file.redactions}, sha256: ${file.sha256}) ===\n${file.text}`)
      .join('\n\n') +
    '\n'
  )
}

function tailLogExcerpt(report: FeedbackReport, maxChars = LOG_EXCERPT_MAX_CHARS): string {
  const files = report.diagnostics?.files ?? []
  if (files.length === 0) return ''
  const combined = files
    .map((f) => `[${f.name}] ${f.text.trim()}`)
    .filter((part) => part.length > 0)
    .join('\n')
  if (!combined) return ''
  return combined.length > maxChars ? `...${combined.slice(combined.length - (maxChars - 3))}` : combined
}

function crashSummaryLine(crash: FeedbackReport['crash']): string {
  if (!crash) return 'Crash state: none'
  return `Crash state: prevShutdown=${crash.prevShutdown}, earlyDeath=${crash.earlyDeath}, consecutive=${crash.consecutive}, crashLogs=${crash.crashLogs}, dumps=${crash.dumps.length}`
}

function sanitizeHeaderValue(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function ticketSubject(ticket: FeedbackTicketV1): string {
  const raw = sanitizeHeaderValue(`[Metis Ticket ${ticket.ticketId}] ${kindLabel(ticket.kind)}: ${ticket.summary}`)
  return raw.length > 140 ? `${raw.slice(0, 137)}...` : raw
}

function ticketHeaderLines(ticket: FeedbackTicketV1, zipName?: string): string[] {
  return [
    `Ticket: ${ticket.ticketId} (${kindLabel(ticket.kind)})`,
    `App: Metis ${ticket.app.version} (${ticket.app.platform}/${ticket.app.arch}, OS ${ticket.app.osVersion}, packaged=${ticket.app.packaged})`,
    crashSummaryLine(ticket.crash),
    `Diagnostics files: ${ticket.diagnosticsCount}`,
    `Bundle folder: Downloads/Metis-Ticket-${ticket.ticketId}`,
    ...(zipName
      ? [`Diagnostics zip: ${zipName} (attach it from the bundle folder if it is not already attached)`]
      : []),
    `Approve for agent: ${ticket.agentSpec.approveHint} --by twalteur@amaris.com`
  ]
}

function formatTicketBody(
  ticket: FeedbackTicketV1,
  report: FeedbackReport,
  descLimit: number,
  logLimit: number,
  lineEnding: '\n' | '\r\n',
  zipName?: string
): string {
  const desc =
    ticket.description.length > descLimit
      ? `${ticket.description.slice(0, Math.max(0, descLimit - 3))}...`
      : ticket.description
  const sections = [...ticketHeaderLines(ticket, zipName), '', 'Description:', desc]
  if (logLimit > 0) {
    const excerpt = tailLogExcerpt(report, logLimit)
    if (excerpt) sections.push('', 'Redacted log tail:', excerpt)
  }
  return sections.join(lineEnding)
}

function buildBoundedComposeUrl(
  prefix: string,
  ticket: FeedbackTicketV1,
  report: FeedbackReport,
  maxChars: number,
  lineEnding: '\n' | '\r\n',
  zipName?: string
): string {
  let logLimit = LOG_EXCERPT_MAX_CHARS
  let descLimit = 700
  let candidate =
    prefix + encodeURIComponent(formatTicketBody(ticket, report, descLimit, logLimit, lineEnding, zipName))
  while (candidate.length > maxChars && logLimit > 0) {
    logLimit = Math.max(0, logLimit - 100)
    candidate = prefix + encodeURIComponent(formatTicketBody(ticket, report, descLimit, logLimit, lineEnding, zipName))
  }
  while (candidate.length > maxChars && descLimit > 40) {
    descLimit = Math.max(40, descLimit - 80)
    candidate = prefix + encodeURIComponent(formatTicketBody(ticket, report, descLimit, 0, lineEnding, zipName))
  }
  if (candidate.length > maxChars) {
    const compactBody = [
      `Ticket: ${ticket.ticketId} (${kindLabel(ticket.kind)})`,
      `App: Metis ${ticket.app.version} (${ticket.app.platform}/${ticket.app.arch})`,
      `Bundle folder: Downloads/Metis-Ticket-${ticket.ticketId}`,
      ...(zipName ? [`Attach: ${zipName}`] : []),
      `Approve: ${ticket.agentSpec.approveHint}`
    ].join(lineEnding)
    candidate = prefix + encodeURIComponent(compactBody)
  }
  if (candidate.length > maxChars) {
    candidate = candidate.slice(0, maxChars).replace(/%[0-9A-Fa-f]?$/, '')
  }
  return candidate
}

export function buildFeedbackMailtoUrl(ticket: FeedbackTicketV1, report: FeedbackReport, zipName?: string): string {
  const to = ticket.recipients.length > 0 ? ticket.recipients.join(',') : DEFAULT_FEEDBACK_EMAIL_CSV
  const subject = ticketSubject(ticket)
  const prefix = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=`
  return buildBoundedComposeUrl(prefix, ticket, report, MAX_MAILTO_URL_CHARS, '\r\n', zipName)
}

export function buildOutlookWebComposeUrl(ticket: FeedbackTicketV1, report: FeedbackReport, zipName?: string): string {
  const to = ticket.recipients.length > 0 ? ticket.recipients.join(',') : DEFAULT_FEEDBACK_EMAIL_CSV
  const subject = ticketSubject(ticket)
  const prefix = `${OUTLOOK_WEB_COMPOSE_BASE}?to=${encodeURIComponent(to)}&subject=${encodeURIComponent(subject)}&body=`
  return buildBoundedComposeUrl(prefix, ticket, report, MAX_OUTLOOK_WEB_URL_CHARS, '\r\n', zipName)
}

export function buildFeedbackCopyText(ticket: FeedbackTicketV1, report: FeedbackReport, zipName?: string): string {
  const to = ticket.recipients.length > 0 ? ticket.recipients.join(', ') : DEFAULT_FEEDBACK_RECIPIENTS.join(', ')
  const subject = ticketSubject(ticket)
  const body = formatTicketBody(ticket, report, 4000, 1200, '\n', zipName)
  return [`To: ${to}`, `Subject: ${subject}`, '', body].join('\n')
}

function wrapBase64(buffer: Buffer): string {
  const raw = buffer.toString('base64')
  const lines: string[] = []
  for (let i = 0; i < raw.length; i += 76) {
    lines.push(raw.slice(i, i + 76))
  }
  return lines.join('\r\n')
}

export function buildFeedbackEml(
  ticket: FeedbackTicketV1,
  report: FeedbackReport,
  ticketJson: string,
  diagnosticsLog: string,
  attachedLogName: string,
  zip?: { name: string; bytes: Buffer } | null
): string {
  const to = ticket.recipients.length > 0 ? ticket.recipients.join(', ') : DEFAULT_FEEDBACK_RECIPIENTS.join(', ')
  const subject = ticketSubject(ticket)
  const boundary = `----=_MetisTicket_${ticket.ticketId}`
  const bodyText = formatTicketBody(ticket, report, 4000, 1200, '\r\n', zip?.name)

  const parts: string[] = [
    [
      `--${boundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(bodyText, 'utf8'))
    ].join('\r\n'),
    [
      `--${boundary}`,
      `Content-Type: text/plain; charset="utf-8"; name="${attachedLogName}"`,
      `Content-Disposition: attachment; filename="${attachedLogName}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(diagnosticsLog, 'utf8'))
    ].join('\r\n'),
    [
      `--${boundary}`,
      'Content-Type: application/json; name="ticket.json"',
      'Content-Disposition: attachment; filename="ticket.json"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(ticketJson, 'utf8'))
    ].join('\r\n')
  ]

  if (zip) {
    parts.push(
      [
        `--${boundary}`,
        `Content-Type: application/zip; name="${zip.name}"`,
        `Content-Disposition: attachment; filename="${zip.name}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(zip.bytes)
      ].join('\r\n')
    )
  }

  if (report.screenshot) {
    parts.push(
      [
        `--${boundary}`,
        'Content-Type: image/jpeg; name="screenshot.jpg"',
        'Content-Disposition: attachment; filename="screenshot.jpg"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(Buffer.from(report.screenshot.base64, 'base64'))
      ].join('\r\n')
    )
  }

  return [
    `To: ${to}`,
    `Subject: ${subject}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    ...parts,
    `--${boundary}--`,
    ''
  ].join('\r\n')
}

/**
 * Materialize an approvable local feedback ticket, write the redacted bundle directory, full log file,
 * and RFC-5322 .eml draft to Downloads, then open the .eml draft in Outlook desktop (with the log file
 * already attached) or fall back to prefilled Outlook Web compose + revealing the log file.
 */
export async function dispatchFeedbackTicketAndEmail(
  report: FeedbackReport,
  rawReportJson: string,
  deps: TicketEmailDispatchDeps,
  zipBytes?: Buffer | null,
  /** False when the service has the report: the bundle is kept, and no mail is opened. */
  openDraft = true
): Promise<TicketEmailDispatchResult> {
  const ticketId = ticketIdFromReportId(report.reportId)
  const recipients = resolveRecipients(deps.recipients)
  const ticketsDir = join(deps.userDataPath, FEEDBACK_TICKETS_DIR)
  const ticketPath = join(ticketsDir, `${ticketId}.json`)
  const bundleDir = join(deps.downloadsPath, `Metis-Ticket-${ticketId}`)
  const emlPath = join(bundleDir, `Metis-Ticket-${ticketId}.eml`)
  const attachedLogName = `Metis-Diagnostics-${ticketId}.log`
  const diagnosticsLogPath = join(bundleDir, attachedLogName)

  const ticket: FeedbackTicketV1 = {
    schema: FEEDBACK_TICKET_SCHEMA,
    ticketId,
    reportId: report.reportId,
    kind: report.kind,
    status: 'pending_approval',
    recipients,
    createdAt: report.createdAt,
    summary: firstLine(report.text),
    description: report.text,
    app: report.app,
    crash: report.crash,
    diagnosticsCount: report.diagnostics?.files.length ?? 0,
    bundleDir,
    agentSpec: {
      targetTag: 'metis-factory',
      mode: report.kind === 'feature' ? 'build-feature' : 'fix-bug',
      approveHint: `node scripts/feedback/approve-ticket.mjs --approve ${ticketId}`
    }
  }

  const ticketJson = JSON.stringify(ticket, null, 2) + '\n'
  const emlTicketJson = JSON.stringify({ ...ticket, bundleDir: `Downloads/Metis-Ticket-${ticketId}` }, null, 2) + '\n'
  const diagnosticsLog = formatDiagnosticsLog(ticket, report)
  const attachedLogBytes = Buffer.byteLength(diagnosticsLog, 'utf8')
  const attachedLogFiles = report.diagnostics?.files.length ?? 0
  const zip = zipBytes && zipBytes.length > 0 ? { name: diagnosticsZipName(ticketId), bytes: zipBytes } : null
  const emlContent = buildFeedbackEml(ticket, report, emlTicketJson, diagnosticsLog, attachedLogName, zip)

  await mkdir(ticketsDir, { recursive: true, mode: 0o700 })
  await writeFile(ticketPath, ticketJson, { encoding: 'utf8', mode: 0o600 })
  await chmod(ticketPath, 0o600).catch(() => undefined)

  await mkdir(bundleDir, { recursive: true, mode: 0o700 })
  // The zip goes first and its failure is not fatal: the .eml embeds the same bytes, so the ticket is never left
  // half written because of it. One line, no content.
  const zipPath = zip ? join(bundleDir, zip.name) : null
  let zipOnDisk: string | null = null
  if (zip && zipPath) {
    try {
      await writeFile(zipPath, zip.bytes, { mode: 0o600 })
      zipOnDisk = zipPath
    } catch (error) {
      console.warn(
        `[feedback] diagnostics zip not written to the ticket folder (${(error as NodeJS.ErrnoException).code ?? 'error'})`
      )
    }
  }
  await writeFile(join(bundleDir, 'ticket.json'), ticketJson, { encoding: 'utf8', mode: 0o600 })
  await writeFile(join(bundleDir, 'report.json'), rawReportJson, { encoding: 'utf8', mode: 0o600 })
  await writeFile(join(bundleDir, 'diagnostics.log'), diagnosticsLog, {
    encoding: 'utf8',
    mode: 0o600
  })
  await writeFile(diagnosticsLogPath, diagnosticsLog, {
    encoding: 'utf8',
    mode: 0o600
  })
  await writeFile(emlPath, emlContent, { encoding: 'utf8', mode: 0o600 })
  if (report.screenshot) {
    await writeFile(join(bundleDir, 'screenshot.jpg'), Buffer.from(report.screenshot.base64, 'base64'), {
      mode: 0o600
    })
  }

  // The compose fallbacks tell the user to attach the file, so they name it only when it is on disk.
  const mailtoUrl = buildFeedbackMailtoUrl(ticket, report, zipOnDisk ? zip?.name : undefined)
  const outlookWebUrl = buildOutlookWebComposeUrl(ticket, report, zipOnDisk ? zip?.name : undefined)
  const copyText = buildFeedbackCopyText(ticket, report, zipOnDisk ? zip?.name : undefined)

  let delivery: 'outlook-desktop-eml' | 'outlook-web' = 'outlook-web'
  const openedEml =
    openDraft && deps.openEmlDraft ? await Promise.resolve(deps.openEmlDraft(emlPath)).catch(() => false) : false
  if (openedEml) {
    delivery = 'outlook-desktop-eml'
  } else if (openDraft) {
    await Promise.resolve(deps.openExternal(outlookWebUrl)).catch(() => undefined)
    try {
      deps.revealLogFile?.(zipOnDisk ?? diagnosticsLogPath)
    } catch {
      /* best-effort reveal */
    }
  }

  return {
    ok: true,
    ticketId,
    ticketPath,
    bundleDir,
    emlPath,
    diagnosticsLogPath,
    attachedLogName,
    attachedLogFiles,
    attachedLogBytes,
    ...(zip ? { attachedZipName: zip.name, attachedZipBytes: zip.bytes.length } : {}),
    delivery,
    mailtoUrl,
    outlookWebUrl,
    copyText,
    ticket
  }
}
