#!/usr/bin/env node
/**
 * Owner approval CLI for local Métis feedback tickets.
 *
 * Usage:
 *   node scripts/feedback/approve-ticket.mjs --list [--user-data <dir>]
 *   node scripts/feedback/approve-ticket.mjs --approve <ticketId> --by <email> [--user-data <dir>]
 */
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const TICKET_SCHEMA = 'metis.feedback.ticket.v1'
const AGENT_TASK_SCHEMA = 'metis.agent.task.v1'
const TICKET_ID_RE = /^MFB-[A-F0-9]{8}$/
const SAFE_EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/

function defaultUserDataDir() {
  if (process.env.ASKTOTO_USERDATA) return process.env.ASKTOTO_USERDATA
  const home = homedir()
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'asktoto')
  if (process.platform === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'asktoto')
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'asktoto')
}

function parseArgs(argv) {
  const out = { list: false, approve: '', by: '', userData: '', help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') out.list = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else if (arg === '--approve' && argv[i + 1]) out.approve = argv[++i]
    else if (arg === '--by' && argv[i + 1]) out.by = argv[++i]
    else if (arg === '--user-data' && argv[i + 1]) out.userData = argv[++i]
  }
  return out
}

function printHelp() {
  console.log(
    [
      'Métis Feedback Ticket Approval CLI',
      '',
      'Usage:',
      '  node scripts/feedback/approve-ticket.mjs --list [--user-data <dir>]',
      '  node scripts/feedback/approve-ticket.mjs --approve MFB-XXXXXXXX --by twalteur@amaris.com [--user-data <dir>]'
    ].join('\n')
  )
}

async function listTickets(userDataDir) {
  const ticketsDir = join(userDataDir, 'feedback-tickets')
  let names = []
  try {
    names = await readdir(ticketsDir)
  } catch {
    return []
  }
  const tickets = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    if (!TICKET_ID_RE.test(id)) continue
    try {
      const parsed = JSON.parse(await readFile(join(ticketsDir, name), 'utf8'))
      if (parsed && parsed.schema === TICKET_SCHEMA) tickets.push(parsed)
    } catch {
      /* skip malformed files */
    }
  }
  tickets.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  return tickets
}

async function approveTicket(userDataDir, rawId, rawBy) {
  const ticketId = rawId.trim().toUpperCase()
  if (!TICKET_ID_RE.test(ticketId)) {
    throw new Error(`Invalid ticket id: ${rawId}`)
  }
  const approvedBy = rawBy.trim()
  if (!approvedBy || /[\r\n]/.test(rawBy) || !SAFE_EMAIL_RE.test(approvedBy)) {
    throw new Error('Pass a valid approver email with --by (e.g. --by twalteur@amaris.com).')
  }
  const ticketsDir = join(userDataDir, 'feedback-tickets')
  const ticketPath = join(ticketsDir, `${ticketId}.json`)
  const ticket = JSON.parse(await readFile(ticketPath, 'utf8'))
  if (!ticket || ticket.schema !== TICKET_SCHEMA || ticket.ticketId !== ticketId) {
    throw new Error(`Unsupported ticket schema in ${ticketPath}`)
  }
  if (ticket.status === 'rejected') {
    throw new Error(`Ticket ${ticketId} was rejected and cannot be approved.`)
  }
  const approvedAt = new Date().toISOString()
  const tasksDir = join(ticketsDir, 'agent-tasks')
  const taskPath = join(tasksDir, `${ticketId}.task.json`)
  const briefPath = join(tasksDir, `${ticketId}.task.md`)

  const updated = {
    ...ticket,
    status: 'approved_for_agent',
    approvedAt: ticket.approvedAt ?? approvedAt,
    approvedBy: ticket.approvedBy ?? approvedBy,
    agentTaskPath: taskPath
  }

  const task = {
    schema: AGENT_TASK_SCHEMA,
    ticketId: updated.ticketId,
    reportId: updated.reportId,
    kind: updated.kind,
    mode: updated.agentSpec?.mode ?? (updated.kind === 'feature' ? 'build-feature' : 'fix-bug'),
    targetTag: updated.agentSpec?.targetTag ?? 'metis-factory',
    approvedAt: updated.approvedAt,
    approvedBy: updated.approvedBy,
    summary: updated.summary,
    description: updated.description,
    app: updated.app,
    crash: updated.crash,
    bundleDir: updated.bundleDir,
    ticketPath
  }

  const brief = [
    `# Agent Task: ${task.ticketId} (${task.mode})`,
    '',
    `- **Ticket ID:** ${task.ticketId}`,
    `- **Report ID:** ${task.reportId}`,
    `- **Kind:** ${task.kind}`,
    `- **Target Tag:** ${task.targetTag}`,
    `- **Approved By:** ${task.approvedBy}`,
    `- **Approved At:** ${task.approvedAt}`,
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

  await mkdir(tasksDir, { recursive: true, mode: 0o700 })
  await writeFile(ticketPath, JSON.stringify(updated, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await chmod(ticketPath, 0o600).catch(() => undefined)
  await writeFile(taskPath, JSON.stringify(task, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await chmod(taskPath, 0o600).catch(() => undefined)
  await writeFile(briefPath, brief, { encoding: 'utf8', mode: 0o600 })
  await chmod(briefPath, 0o600).catch(() => undefined)

  return { ticket: updated, taskPath, briefPath }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (!args.list && !args.approve)) {
    printHelp()
    process.exit(args.help ? 0 : 1)
  }
  const userDataDir = args.userData || defaultUserDataDir()
  if (args.list) {
    const tickets = await listTickets(userDataDir)
    console.log(JSON.stringify({ userDataDir, count: tickets.length, tickets }, null, 2))
    return
  }
  const result = await approveTicket(userDataDir, args.approve, args.by)
  console.log(JSON.stringify({ ok: true, ticketId: result.ticket.ticketId, status: result.ticket.status, taskPath: result.taskPath, briefPath: result.briefPath }, null, 2))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
