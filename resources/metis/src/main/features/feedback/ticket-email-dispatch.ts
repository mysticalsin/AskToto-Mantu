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

export const FEEDBACK_TICKET_SCHEMA = 'metis.feedback.ticket.v1'
export const FEEDBACK_TICKETS_DIR = 'feedback-tickets'
export const MAX_MAILTO_URL_CHARS = 1900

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
  recipients?: string[]
}

export interface TicketEmailDispatchResult {
  ok: true
  ticketId: string
  ticketPath: string
  bundleDir: string
  mailtoUrl: string
  ticket: FeedbackTicketV1
}

export function ticketIdFromReportId(reportId: string): string {
  const clean = reportId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()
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

function formatDiagnosticsLog(report: FeedbackReport): string {
  const files = report.diagnostics?.files ?? []
  if (files.length === 0) return 'No diagnostic log files attached.\n'
  return (
    files
      .map((file) => `=== ${file.name} (redactions: ${file.redactions}, sha256: ${file.sha256}) ===\n${file.text}`)
      .join('\n\n') + '\n'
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

export function buildFeedbackMailtoUrl(ticket: FeedbackTicketV1, report: FeedbackReport): string {
  const to = ticket.recipients.length > 0 ? ticket.recipients.join(',') : DEFAULT_FEEDBACK_EMAIL_CSV
  const subjectRaw = `[Métis Ticket ${ticket.ticketId}] ${kindLabel(ticket.kind)}: ${ticket.summary}`
  const subject = subjectRaw.length > 140 ? `${subjectRaw.slice(0, 137)}...` : subjectRaw
  const prefix = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=`

  const headerLines = [
    `Ticket: ${ticket.ticketId} (${kindLabel(ticket.kind)})`,
    `App: Metis ${ticket.app.version} (${ticket.app.platform}/${ticket.app.arch}, OS ${ticket.app.osVersion}, packaged=${ticket.app.packaged})`,
    crashSummaryLine(ticket.crash),
    `Diagnostics files: ${ticket.diagnosticsCount}`,
    `Bundle: ${ticket.bundleDir}`,
    `Approve for agent: ${ticket.agentSpec.approveHint} --by twalteur@amaris.com`
  ]

  const buildBody = (descLimit: number, logLimit: number): string => {
    const desc =
      ticket.description.length > descLimit
        ? `${ticket.description.slice(0, Math.max(0, descLimit - 3))}...`
        : ticket.description
    const sections = [...headerLines, '', 'Description:', desc]
    if (logLimit > 0) {
      const excerpt = tailLogExcerpt(report, logLimit)
      if (excerpt) sections.push('', 'Redacted log tail:', excerpt)
    }
    return sections.join('\n')
  }

  let logLimit = LOG_EXCERPT_MAX_CHARS
  let descLimit = 700
  let candidate = prefix + encodeURIComponent(buildBody(descLimit, logLimit))
  while (candidate.length > MAX_MAILTO_URL_CHARS && logLimit > 0) {
    logLimit = Math.max(0, logLimit - 100)
    candidate = prefix + encodeURIComponent(buildBody(descLimit, logLimit))
  }
  while (candidate.length > MAX_MAILTO_URL_CHARS && descLimit > 40) {
    descLimit = Math.max(40, descLimit - 80)
    candidate = prefix + encodeURIComponent(buildBody(descLimit, 0))
  }
  if (candidate.length > MAX_MAILTO_URL_CHARS) {
    const compactBody = [
      `Ticket: ${ticket.ticketId} (${kindLabel(ticket.kind)})`,
      `App: Metis ${ticket.app.version} (${ticket.app.platform}/${ticket.app.arch})`,
      `Bundle: ${ticket.bundleDir}`,
      `Approve: ${ticket.agentSpec.approveHint}`
    ].join('\n')
    candidate = prefix + encodeURIComponent(compactBody)
  }
  if (candidate.length > MAX_MAILTO_URL_CHARS) {
    candidate = candidate.slice(0, MAX_MAILTO_URL_CHARS).replace(/%[0-9A-Fa-f]?$/, '')
  }
  return candidate
}

/**
 * Materialize an approvable local feedback ticket, write the redacted bundle directory to Downloads,
 * and hand off a bounded mailto draft to the OS mail client.
 */
export async function dispatchFeedbackTicketAndEmail(
  report: FeedbackReport,
  rawReportJson: string,
  deps: TicketEmailDispatchDeps
): Promise<TicketEmailDispatchResult> {
  const ticketId = ticketIdFromReportId(report.reportId)
  const recipients = resolveRecipients(deps.recipients)
  const ticketsDir = join(deps.userDataPath, FEEDBACK_TICKETS_DIR)
  const ticketPath = join(ticketsDir, `${ticketId}.json`)
  const bundleDir = join(deps.downloadsPath, `Metis-Ticket-${ticketId}`)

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

  await mkdir(ticketsDir, { recursive: true, mode: 0o700 })
  await writeFile(ticketPath, ticketJson, { encoding: 'utf8', mode: 0o600 })
  await chmod(ticketPath, 0o600).catch(() => undefined)

  await mkdir(bundleDir, { recursive: true, mode: 0o700 })
  await writeFile(join(bundleDir, 'ticket.json'), ticketJson, { encoding: 'utf8', mode: 0o600 })
  await writeFile(join(bundleDir, 'report.json'), rawReportJson, { encoding: 'utf8', mode: 0o600 })
  await writeFile(join(bundleDir, 'diagnostics.log'), formatDiagnosticsLog(report), {
    encoding: 'utf8',
    mode: 0o600
  })
  if (report.screenshot) {
    await writeFile(join(bundleDir, 'screenshot.jpg'), Buffer.from(report.screenshot.base64, 'base64'), {
      mode: 0o600
    })
  }

  const mailtoUrl = buildFeedbackMailtoUrl(ticket, report)
  await Promise.resolve(deps.openExternal(mailtoUrl)).catch(() => undefined)

  return { ok: true, ticketId, ticketPath, bundleDir, mailtoUrl, ticket }
}
