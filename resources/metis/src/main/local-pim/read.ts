import {
  localPimSnapshot,
  type LocalPimAccess,
  type LocalPimAgendaItem,
  type LocalPimSnapshot,
  type LocalPimSourceKind,
  type LocalPimTaskItem,
  type LocalPimVia
} from '@shared/local-pim'
import { parseLocalPimStdout, parseOutlookGetResult, type ParsedAgenda, type ParsedLocalPim, type ParsedTask } from './parse'
import {
  MAC_EVENTKIT_READ_SCRIPT,
  MAC_EVENTKIT_REQUEST_SCRIPT,
  MAC_OUTLOOK_PROBE_SCRIPT,
  MAC_OUTLOOK_READ_SCRIPT,
  WIN_OUTLOOK_PROBE_SCRIPT,
  WIN_OUTLOOK_READ_SCRIPT
} from './scripts'

export interface LocalPimExecResult {
  ok: boolean
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface LocalPimCommand {
  file: string
  args: readonly string[]
  timeoutMs: number
}

export type LocalPimExec = (command: LocalPimCommand) => Promise<LocalPimExecResult>

export interface ReadLocalPimInput {
  enabled: boolean
  platform: 'darwin' | 'win32' | 'linux' | 'other'
  exec: LocalPimExec
  now?: Date
  systemRoot?: string
}

const PROBE_MS = 4_000
const READ_MS = 8_000
const REQUEST_MS = 20_000
const MARKER = 'metis-pim-argv'
const OSASCRIPT = '/usr/bin/osascript'

interface Piece {
  status: string
  agenda: ParsedAgenda[]
  tasks: ParsedTask[]
  agendaAccess: LocalPimAccess
  taskAccess: LocalPimAccess
  via: LocalPimVia
}

function powershell(systemRoot: string | undefined): string {
  const root = (systemRoot ?? 'C:\\Windows').replace(/[\\/]+$/, '')
  return `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

function allowed(file: string, systemRoot: string | undefined): boolean {
  return file === OSASCRIPT || file === powershell(systemRoot)
}

async function run(exec: LocalPimExec, command: LocalPimCommand, systemRoot: string | undefined): Promise<LocalPimExecResult> {
  if (!allowed(command.file, systemRoot)) return { ok: false, stdout: '', stderr: '', timedOut: false }
  try {
    return await exec(command)
  } catch {
    return { ok: false, stdout: '', stderr: '', timedOut: false }
  }
}

function refused(stderr: string): boolean {
  return stderr.includes('-1743') || stderr.toLowerCase().includes('not authorized')
}

function pieceFrom(result: LocalPimExecResult, via: LocalPimVia): Piece {
  const blank = (status: string): Piece => ({
    status,
    agenda: [],
    tasks: [],
    agendaAccess: 'unknown',
    taskAccess: 'unknown',
    via
  })
  if (result.timedOut) return blank('timeout')
  const parsed: ParsedLocalPim = parseLocalPimStdout(result.stdout)
  if (!parsed.ok && via === 'outlook-mac') {
    const shaped = parseOutlookGetResult(result.stdout)
    if (shaped) return { ...shaped, via }
  }
  if (!parsed.ok) return blank(refused(result.stderr) ? 'permission-denied' : 'error')
  return {
    status: parsed.status,
    agenda: parsed.agenda,
    tasks: parsed.tasks,
    agendaAccess: parsed.agendaAccess,
    taskAccess: parsed.taskAccess,
    via
  }
}

function bestAccess(values: LocalPimAccess[]): LocalPimAccess {
  const order: LocalPimAccess[] = ['full', 'not-determined', 'write-only', 'denied', 'unsupported', 'unknown']
  for (const candidate of order) if (values.includes(candidate)) return candidate
  return 'unknown'
}

function withVia(agenda: ParsedAgenda[], tasks: ParsedTask[], via: LocalPimVia): {
  agenda: LocalPimAgendaItem[]
  tasks: LocalPimTaskItem[]
} {
  return {
    agenda: agenda.map((item) => ({ ...item, via })),
    tasks: tasks.map((item) => ({ ...item, via }))
  }
}

function merge(pieces: Piece[]): LocalPimSnapshot {
  const order: Record<LocalPimVia, number> = { eventkit: 0, 'outlook-win': 1, 'outlook-mac': 2 }
  const sorted = [...pieces].sort((a, b) => order[a.via] - order[b.via])
  const seenAgenda = new Set<string>()
  const seenTasks = new Set<string>()
  const agenda: LocalPimAgendaItem[] = []
  const tasks: LocalPimTaskItem[] = []
  for (const piece of sorted) {
    if (piece.status !== 'ok') continue
    const tagged = withVia(piece.agenda, piece.tasks, piece.via)
    for (const item of tagged.agenda) {
      const key = `${item.title.toLowerCase()}|${item.start}`
      if (seenAgenda.has(key) || agenda.length >= 24) continue
      seenAgenda.add(key)
      agenda.push(item)
    }
    for (const item of tagged.tasks) {
      const key = `${item.title.toLowerCase()}|${item.due}`
      if (seenTasks.has(key) || tasks.length >= 40) continue
      seenTasks.add(key)
      tasks.push(item)
    }
  }
  const access = (side: 'agendaAccess' | 'taskAccess', status?: string): LocalPimAccess =>
    bestAccess(pieces.filter((piece) => (status ? piece.status === status : piece.status === 'ok')).map((piece) => piece[side]))
  if (agenda.length > 0 || tasks.length > 0) {
    return { ...localPimSnapshot('ready'), agenda, tasks, agendaAccess: access('agendaAccess'), taskAccess: access('taskAccess') }
  }
  const rank = ['permission-denied', 'timeout', 'new-outlook', 'app-missing', 'app-not-running', 'unsupported', 'error'] as const
  for (const status of rank) {
    if (!pieces.some((piece) => piece.status === status)) continue
    return {
      ...localPimSnapshot(status),
      agendaAccess: access('agendaAccess', status),
      taskAccess: access('taskAccess', status)
    }
  }
  if (pieces.some((piece) => piece.status === 'ok' || piece.status === 'empty')) {
    return { ...localPimSnapshot('empty'), agendaAccess: access('agendaAccess'), taskAccess: access('taskAccess') }
  }
  return localPimSnapshot('error')
}

function windowArgs(now: Date): [string, string] {
  const start = Math.floor(now.getTime() / 1000) - 3600
  const end = Math.floor(now.getTime() / 1000) + 36 * 3600
  return [String(start), String(end)]
}

export async function readLocalPim(input: ReadLocalPimInput): Promise<LocalPimSnapshot> {
  if (!input.enabled) return localPimSnapshot('off')
  const now = input.now ?? new Date()
  if (input.platform === 'darwin') return readMac(input.exec, now, input.systemRoot)
  if (input.platform === 'win32') return readWindows(input.exec, input.systemRoot)
  return localPimSnapshot('unsupported')
}

async function readMac(exec: LocalPimExec, now: Date, systemRoot: string | undefined): Promise<LocalPimSnapshot> {
  const [start, end] = windowArgs(now)
  const probe = pieceFrom(
    await run(exec, { file: OSASCRIPT, args: ['-e', MAC_OUTLOOK_PROBE_SCRIPT], timeoutMs: PROBE_MS }, systemRoot),
    'outlook-mac'
  )
  const pieces: Piece[] = [
    pieceFrom(
      await run(
        exec,
        {
          file: OSASCRIPT,
          args: ['-l', 'JavaScript', '-e', MAC_EVENTKIT_READ_SCRIPT, MARKER, start, end],
          timeoutMs: READ_MS
        },
        systemRoot
      ),
      'eventkit'
    )
  ]
  if (probe.status === 'installed') {
    pieces.push(
      pieceFrom(
        await run(
          exec,
          { file: OSASCRIPT, args: ['-s', 's', '-e', MAC_OUTLOOK_READ_SCRIPT, MARKER], timeoutMs: READ_MS },
          systemRoot
        ),
        'outlook-mac'
      )
    )
  }
  return merge(pieces)
}

async function readWindows(exec: LocalPimExec, systemRoot: string | undefined): Promise<LocalPimSnapshot> {
  const file = powershell(systemRoot)
  const probe = pieceFrom(
    await run(
      exec,
      { file, args: ['-NoProfile', '-NonInteractive', '-Command', WIN_OUTLOOK_PROBE_SCRIPT], timeoutMs: PROBE_MS },
      systemRoot
    ),
    'outlook-win'
  )
  if (probe.status === 'new-outlook') return { ...localPimSnapshot('new-outlook'), agendaAccess: 'unsupported', taskAccess: 'unsupported' }
  if (probe.status === 'app-missing' || probe.status === 'missing') return localPimSnapshot('app-missing')
  if (probe.status !== 'classic-installed') return localPimSnapshot('error')
  return merge([
    pieceFrom(
      await run(
        exec,
        { file, args: ['-NoProfile', '-NonInteractive', '-Command', WIN_OUTLOOK_READ_SCRIPT], timeoutMs: READ_MS },
        systemRoot
      ),
      'outlook-win'
    )
  ])
}

export async function requestLocalPimAccess(input: {
  platform: ReadLocalPimInput['platform']
  exec: LocalPimExec
  confirmed: boolean
  /** The privacy toggle. Off refuses the prompt and starts no process. */
  enabled: boolean
}): Promise<{ agenda: Exclude<LocalPimAccess, 'unknown'>; tasks: Exclude<LocalPimAccess, 'unknown'> }> {
  const denied = { agenda: 'denied' as const, tasks: 'denied' as const }
  if (!input.enabled || !input.confirmed || input.platform !== 'darwin') return denied
  const result = await run(
    input.exec,
    { file: OSASCRIPT, args: ['-l', 'JavaScript', '-e', MAC_EVENTKIT_REQUEST_SCRIPT, MARKER], timeoutMs: REQUEST_MS },
    undefined
  )
  if (result.timedOut) return denied
  const parsed = parseLocalPimStdout(result.stdout)
  if (!parsed.ok) return denied
  const narrow = (value: LocalPimAccess): Exclude<LocalPimAccess, 'unknown'> => (value === 'unknown' ? 'denied' : value)
  return { agenda: narrow(parsed.agendaAccess), tasks: narrow(parsed.taskAccess) }
}
