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

type AppleNode = string | number | boolean | null | AppleNode[]

/** osascript -s s text for the classic Outlook `get` list. Null when it is not that shape. */
export function parseOutlookGetResult(stdout: string): ParsedLocalPim | null {
  const trimmed = stdout.trim()
  if (!trimmed.startsWith('{')) return null
  let tree: AppleNode
  try {
    tree = readApple(trimmed, { i: 0 })
  } catch {
    return null
  }
  if (!Array.isArray(tree) || tree.length < 9) return null
  const subjects = asList(tree[1])
  const starts = asList(tree[2])
  const ends = asList(tree[3])
  const locations = asList(tree[4])
  const taskTitles = asList(tree[6])
  const dues = asList(tree[7])
  const agenda: ParsedAgenda[] = []
  for (let i = 0; i < subjects.length && agenda.length < AGENDA_CAP; i++) {
    const title = clean(textOf(subjects[i]), 180)
    if (!title) continue
    agenda.push({
      title,
      start: appleDate(starts[i]),
      end: appleDate(ends[i]),
      allDay: false,
      calendar: 'Calendar',
      sourceKind: 'other',
      location: clean(textOf(locations[i]), 80)
    })
  }
  const tasks: ParsedTask[] = []
  for (let i = 0; i < taskTitles.length && tasks.length < TASK_CAP; i++) {
    const title = clean(textOf(taskTitles[i]), 180)
    if (!title) continue
    tasks.push({ title, due: appleDate(dues[i]), list: 'Tasks', sourceKind: 'other' })
  }
  return { ok: true, status: 'ok', agenda, tasks, agendaAccess: 'full', taskAccess: 'full' }
}

function asList(node: AppleNode | undefined): AppleNode[] {
  if (Array.isArray(node)) return node
  if (node == null) return []
  return [node]
}

function textOf(node: AppleNode | undefined): string {
  return typeof node === 'string' ? node : ''
}

function appleDate(node: AppleNode | undefined): string {
  if (typeof node !== 'string' || !node) return ''
  const plain = node.replace(/^[A-Za-z]+, /, '').replace(' at ', ' ')
  const time = Date.parse(plain)
  return Number.isNaN(time) ? '' : new Date(time).toISOString()
}

function readApple(source: string, cursor: { i: number }): AppleNode {
  const skip = (): void => {
    while (source[cursor.i] === ' ' || source[cursor.i] === '\n' || source[cursor.i] === '\r' || source[cursor.i] === '\t') cursor.i += 1
  }
  skip()
  if (source.startsWith('missing value', cursor.i)) {
    cursor.i += 'missing value'.length
    return null
  }
  if (source.startsWith('date "', cursor.i)) {
    cursor.i += 'date "'.length
    return readQuoted(source, cursor)
  }
  if (source[cursor.i] === '"') {
    cursor.i += 1
    return readQuoted(source, cursor)
  }
  if (source[cursor.i] === '{') {
    cursor.i += 1
    const list: AppleNode[] = []
    skip()
    if (source[cursor.i] === '}') {
      cursor.i += 1
      return list
    }
    while (cursor.i < source.length) {
      list.push(readApple(source, cursor))
      skip()
      if (source[cursor.i] === ',') {
        cursor.i += 1
        continue
      }
      if (source[cursor.i] === '}') cursor.i += 1
      break
    }
    return list
  }
  if (source.startsWith('true', cursor.i)) {
    cursor.i += 4
    return true
  }
  if (source.startsWith('false', cursor.i)) {
    cursor.i += 5
    return false
  }
  const num = /^-?\d+/.exec(source.slice(cursor.i))
  if (num) {
    cursor.i += num[0].length
    return Number(num[0])
  }
  throw new Error('unreadable')
}

function readQuoted(source: string, cursor: { i: number }): string {
  let out = ''
  while (cursor.i < source.length && source[cursor.i] !== '"') {
    if (source[cursor.i] === '\\') {
      cursor.i += 1
      out += source[cursor.i] ?? ''
      cursor.i += 1
      continue
    }
    out += source[cursor.i]
    cursor.i += 1
  }
  cursor.i += 1
  return out
}
