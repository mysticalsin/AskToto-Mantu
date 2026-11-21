const STATUSES = new Set([
  'ok',
  'empty',
  'permission-denied',
  'app-missing',
  'app-not-running',
  'timeout',
  'unsupported',
  'new-outlook',
  'error',
  'classic-installed',
  'installed',
  'missing'
])

const ACCESS = new Set(['full', 'denied', 'not-determined', 'write-only', 'unsupported', 'unknown'])
const SOURCES = new Set(['exchange', 'local', 'caldav', 'other'])
const AGENDA_CAP = 24
const TASK_CAP = 40

export interface ParsedAgenda {
  title: string
  start: string
  end: string
  allDay: boolean
  calendar: string
  sourceKind: 'exchange' | 'local' | 'caldav' | 'other'
  location: string
}

export interface ParsedTask {
  title: string
  due: string
  list: string
  sourceKind: 'exchange' | 'local' | 'caldav' | 'other'
}

export interface ParsedLocalPim {
  ok: boolean
  status: string
  agenda: ParsedAgenda[]
  tasks: ParsedTask[]
  agendaAccess: 'full' | 'denied' | 'not-determined' | 'write-only' | 'unsupported' | 'unknown'
  taskAccess: 'full' | 'denied' | 'not-determined' | 'write-only' | 'unsupported' | 'unknown'
}

const FAILED: ParsedLocalPim = {
  ok: false,
  status: 'error',
  agenda: [],
  tasks: [],
  agendaAccess: 'unknown',
  taskAccess: 'unknown'
}

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\u0000-\u001F]/g, ' ').trim()
  return text.length > max ? text.slice(0, max) : text
}

function iso(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return ''
  const time = Date.parse(value)
  return Number.isNaN(time) ? '' : new Date(time).toISOString()
}

function sourceKind(value: unknown): ParsedAgenda['sourceKind'] {
  return typeof value === 'string' && SOURCES.has(value) ? (value as ParsedAgenda['sourceKind']) : 'other'
}

function agendaItem(row: Record<string, unknown>): ParsedAgenda | null {
  const title = clean(row.title, 180)
  if (!title) return null
  return {
    title,
    start: iso(row.start),
    end: iso(row.end),
    allDay: row.allDay === true,
    calendar: clean(row.calendar, 80),
    sourceKind: sourceKind(row.sourceKind),
    location: clean(row.location, 80)
  }
}

function taskItem(row: Record<string, unknown>): ParsedTask | null {
  const title = clean(row.title, 180)
  if (!title) return null
  return { title, due: iso(row.due), list: clean(row.list, 80), sourceKind: sourceKind(row.sourceKind) }
}

/** Line protocol from a local read. Unknown keys are ignored. Items are kept only for status ok. */
export function parseLocalPimStdout(stdout: string): ParsedLocalPim {
  if (!stdout.trim()) return FAILED
  let status: string | null = null
  let agendaAccess: ParsedLocalPim['agendaAccess'] = 'unknown'
  let taskAccess: ParsedLocalPim['taskAccess'] = 'unknown'
  const agenda: ParsedAgenda[] = []
  const tasks: ParsedTask[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let row: unknown
    try {
      row = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    if (rec.k === 'end') break
    if (rec.k === 'status' && status === null && typeof rec.v === 'string' && STATUSES.has(rec.v)) {
      status = rec.v
      continue
    }
    if (rec.k === 'access' && typeof rec.v === 'string' && ACCESS.has(rec.v)) {
      if (rec.side === 'agenda') agendaAccess = rec.v as ParsedLocalPim['agendaAccess']
      if (rec.side === 'tasks') taskAccess = rec.v as ParsedLocalPim['taskAccess']
      continue
    }
    if (rec.k === 'agenda' && agenda.length < AGENDA_CAP) {
      const item = agendaItem(rec)
      if (item) agenda.push(item)
      continue
    }
    if (rec.k === 'task' && tasks.length < TASK_CAP) {
      const item = taskItem(rec)
      if (item) tasks.push(item)
    }
  }
  if (!status) return FAILED
  const keep = status === 'ok'
  return { ok: true, status, agenda: keep ? agenda : [], tasks: keep ? tasks : [], agendaAccess, taskAccess }
}
