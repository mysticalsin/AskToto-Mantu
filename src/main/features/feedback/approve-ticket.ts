/**
 * Approval pipeline for local feedback tickets.
 * Lets owners (Tony / Thomas) list pending tickets and transition a ticket from
 * `pending_approval` -> `approved_for_agent`, emitting a structured agent task manifest
 * ready for swarm/factory pickup.
 */
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseFeedbackRecipients } from '@shared/feedback-recipients'
import {
  FEEDBACK_TICKETS_DIR,
  FEEDBACK_TICKET_SCHEMA,
  type FeedbackTicketV1
} from './ticket-email-dispatch'

export const AGENT_TASKS_DIR = 'agent-tasks'
export const AGENT_TASK_SCHEMA = 'metis.agent.task.v1'

const TICKET_ID_RE = /^MFB-[A-F0-9]{8}$/

export interface AgentTaskManifestV1 {
  schema: typeof AGENT_TASK_SCHEMA
  ticketId: string
  reportId: string
  kind: FeedbackTicketV1['kind']
  mode: 'build-feature' | 'fix-bug'
  targetTag: 'metis-factory'
  approvedAt: string
  approvedBy: string
  summary: string
  description: string
  app: FeedbackTicketV1['app']
  crash: FeedbackTicketV1['crash']
  bundleDir: string
  ticketPath: string
}

export type ApproveTicketResult =
  | { ok: true; ticket: FeedbackTicketV1; taskPath: string; briefPath: string; task: AgentTaskManifestV1 }
  | { ok: false; error: string }

export function isValidTicketId(ticketId: string): boolean {
  return TICKET_ID_RE.test(ticketId)
}

export async function listFeedbackTickets(userDataPath: string): Promise<FeedbackTicketV1[]> {
  const dir = join(userDataPath, FEEDBACK_TICKETS_DIR)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const tickets: FeedbackTicketV1[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const base = name.slice(0, -'.json'.length)
    if (!isValidTicketId(base)) continue
    try {
      const parsed = JSON.parse(await readFile(join(dir, name), 'utf8')) as Partial<FeedbackTicketV1>
      if (parsed && parsed.schema === FEEDBACK_TICKET_SCHEMA && typeof parsed.ticketId === 'string') {
        tickets.push(parsed as FeedbackTicketV1)
      }
    } catch {
      /* ignore corrupted or partial JSON files */
    }
  }
  tickets.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.ticketId.localeCompare(b.ticketId))
  return tickets
}

function buildAgentBriefMarkdown(task: AgentTaskManifestV1): string {
  const crashLine = task.crash
    ? `prevShutdown=${task.crash.prevShutdown}, earlyDeath=${task.crash.earlyDeath}, consecutive=${task.crash.consecutive}, crashLogs=${task.crash.crashLogs}, dumps=${task.crash.dumps.length}`
    : 'none'
  return [
    `# Agent Task: ${task.ticketId} (${task.mode})`,
    '',
    `- **Ticket ID:** ${task.ticketId}`,
    `- **Report ID:** ${task.reportId}`,
    `- **Kind:** ${task.kind}`,
    `- **Target Tag:** ${task.targetTag}`,
    `- **Approved By:** ${task.approvedBy}`,
    `- **Approved At:** ${task.approvedAt}`,
    `- **App:** Metis ${task.app.version} (${task.app.platform}/${task.app.arch}, OS ${task.app.osVersion})`,
    `- **Crash:** ${crashLine}`,
    `- **Diagnostics Bundle:** ${task.bundleDir}`,
    '',
    '## Summary',
    '',
    task.summary,
    '',
    '## User Report',
    '',
    task.description,
    ''
  ].join('\n')
}

export async function approveFeedbackTicket(opts: {
  userDataPath: string
  ticketId: string
  approvedBy: string
  now?: () => Date
}): Promise<ApproveTicketResult> {
  const ticketId = opts.ticketId.trim().toUpperCase()
  if (!isValidTicketId(ticketId)) {
    return { ok: false, error: `Invalid ticket id: ${opts.ticketId}` }
  }
  const approverRaw = opts.approvedBy.trim()
  const approvers = approverRaw ? parseFeedbackRecipients(approverRaw) : []
  if (approvers.length !== 1) {
    return { ok: false, error: 'Approver must be a single valid email address.' }
  }
  const approvedBy = approvers[0]

  const ticketsDir = join(opts.userDataPath, FEEDBACK_TICKETS_DIR)
  const ticketPath = join(ticketsDir, `${ticketId}.json`)

  let ticket: FeedbackTicketV1
  try {
    const parsed = JSON.parse(await readFile(ticketPath, 'utf8')) as Partial<FeedbackTicketV1>
    if (!parsed || parsed.schema !== FEEDBACK_TICKET_SCHEMA || parsed.ticketId !== ticketId) {
      return { ok: false, error: `Ticket ${ticketId} has an unsupported schema.` }
    }
    ticket = parsed as FeedbackTicketV1
  } catch {
    return { ok: false, error: `Ticket not found: ${ticketId}` }
  }

  if (ticket.status === 'rejected') {
    return { ok: false, error: `Ticket ${ticketId} was rejected and cannot be approved.` }
  }

  const approvedAt = (opts.now ?? (() => new Date()))().toISOString()
  const tasksDir = join(ticketsDir, AGENT_TASKS_DIR)
  const taskPath = join(tasksDir, `${ticketId}.task.json`)
  const briefPath = join(tasksDir, `${ticketId}.task.md`)

  const updated: FeedbackTicketV1 = {
    ...ticket,
    status: 'approved_for_agent',
    approvedAt: ticket.approvedAt ?? approvedAt,
    approvedBy: ticket.approvedBy ?? approvedBy,
    agentTaskPath: taskPath
  }

  const task: AgentTaskManifestV1 = {
    schema: AGENT_TASK_SCHEMA,
    ticketId: updated.ticketId,
    reportId: updated.reportId,
    kind: updated.kind,
    mode: updated.agentSpec.mode,
    targetTag: updated.agentSpec.targetTag,
    approvedAt: updated.approvedAt!,
    approvedBy: updated.approvedBy!,
    summary: updated.summary,
    description: updated.description,
    app: updated.app,
    crash: updated.crash,
    bundleDir: updated.bundleDir,
    ticketPath
  }

  await mkdir(tasksDir, { recursive: true, mode: 0o700 })
  await writeFile(ticketPath, JSON.stringify(updated, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await chmod(ticketPath, 0o600).catch(() => undefined)
  await writeFile(taskPath, JSON.stringify(task, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await chmod(taskPath, 0o600).catch(() => undefined)
  await writeFile(briefPath, buildAgentBriefMarkdown(task), { encoding: 'utf8', mode: 0o600 })
  await chmod(briefPath, 0o600).catch(() => undefined)

  return { ok: true, ticket: updated, taskPath, briefPath, task }
}
