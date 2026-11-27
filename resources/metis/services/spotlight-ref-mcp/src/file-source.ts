import { statSync, readFileSync, type Stats } from 'node:fs'
import path from 'node:path'
import { rankReferences } from './rank'
import { ReferenceSchema, toReference, type Reference, type ReferenceSource } from './source'

export const MAX_DATA_BYTES = 20 * 1024 * 1024
export const MAX_DATA_ROWS = 50_000

export class DataFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DataFileError'
  }
}

/** Absolute path only. Parent segments, a leading `//`, and control characters are refused first. */
export function assertDataPath(raw: string, platform: NodeJS.Platform = process.platform): string {
  if (typeof raw !== 'string' || raw.includes('\0')) {
    throw new DataFileError('refused: SPOTLIGHT_REF_DATA must be an absolute path')
  }
  const text = raw.trim()
  if (text.length === 0) throw new DataFileError('refused: SPOTLIGHT_REF_DATA must be an absolute path')
  if (/[\p{Cc}]/u.test(text) || /^[\\/]{2}/.test(text)) {
    throw new DataFileError('refused: SPOTLIGHT_REF_DATA must be an absolute path')
  }
  if (text.split(/[\\/]+/).includes('..')) {
    throw new DataFileError('refused: SPOTLIGHT_REF_DATA must not contain parent segments')
  }
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(text)) {
      throw new DataFileError('refused: SPOTLIGHT_REF_DATA must be an absolute path')
    }
    return path.win32.normalize(text)
  }
  if (!path.posix.isAbsolute(text)) {
    throw new DataFileError('refused: SPOTLIGHT_REF_DATA must be an absolute path')
  }
  return path.posix.normalize(text)
}

export interface LoadedFile {
  source: ReferenceSource
  loaded: number
  skipped: number
}

/** Load a JSON array or a CSV file once. Invalid rows are skipped. The callback receives counts only. */
export function createFileSource(file: string, log: (line: string) => void): LoadedFile {
  const abs = assertDataPath(file)
  const stat = readStat(abs)
  if (!stat.isFile()) throw new DataFileError('refused: data path is not a file')
  if (stat.size > MAX_DATA_BYTES) throw new DataFileError('refused: file is larger than 20 MB')
  const records = parseRecords(readText(abs))
  if (records.length > MAX_DATA_ROWS) throw new DataFileError('refused: row count exceeds 50000')
  const rows: Reference[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const record of records) {
    const parsed = ReferenceSchema.safeParse(prepare(record))
    if (!parsed.success || seen.has(parsed.data.id)) {
      skipped += 1
      continue
    }
    seen.add(parsed.data.id)
    rows.push(toReference(parsed.data))
  }
  if (skipped > 0) log(`spotlight-ref: skipped invalid rows n=${skipped}`)
  return {
    loaded: rows.length,
    skipped,
    source: {
      async search(query, limit) {
        return rankReferences(rows, query, limit).map((hit) => hit.reference)
      },
      async get(id) {
        return rows.find((row) => row.id === id) ?? null
      }
    }
  }
}

function readStat(file: string): Stats {
  try {
    return statSync(file)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new DataFileError('refused: data file missing')
    throw new DataFileError('refused: data file unreadable')
  }
}

function readText(file: string): string {
  try {
    const raw = readFileSync(file, 'utf8')
    return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  } catch {
    throw new DataFileError('refused: data file unreadable')
  }
}

function parseRecords(raw: string): unknown[] {
  const trimmed = raw.trim()
  if (!trimmed) throw new DataFileError('refused: data file is not a JSON array or CSV')
  if (trimmed.startsWith('[')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed) as unknown
    } catch {
      throw new DataFileError('refused: data file is not a JSON array or CSV')
    }
    if (!Array.isArray(parsed)) throw new DataFileError('refused: data file is not a JSON array or CSV')
    return parsed
  }
  return csvRecords(trimmed)
}

const REQUIRED = ['id', 'client', 'project', 'sector', 'country', 'year', 'topics', 'summary', 'outcome']

function csvRecords(text: string): unknown[] {
  const table = parseCsv(text).filter((row) => row.some((cell) => cell.trim().length > 0))
  const header = table[0]?.map((cell) => cell.trim().toLowerCase())
  if (!header || !REQUIRED.every((name) => header.includes(name))) {
    throw new DataFileError('refused: data file is not a JSON array or CSV')
  }
  const records: unknown[] = []
  for (const cells of table.slice(1)) {
    const rec: Record<string, string> = {}
    header.forEach((name, index) => {
      rec[name] = cells[index] ?? ''
    })
    records.push(rec)
  }
  return records
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? ''
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else quoted = false
      } else field += char
      continue
    }
    if (char === '"') quoted = true
    else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') field += char
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function prepare(row: unknown): unknown {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row
  const rec = row as Record<string, unknown>
  const topics =
    typeof rec.topics === 'string'
      ? rec.topics
          .split(';')
          .map((part) => part.trim())
          .filter((part) => part.length > 0)
      : rec.topics
  const next: Record<string, unknown> = { ...rec, topics, year: coerceYear(rec.year) }
  if ('fictitious' in rec) {
    const flag = coerceBool(rec.fictitious)
    if (flag === undefined) delete next.fictitious
    else next.fictitious = flag
  }
  return next
}

function coerceYear(value: unknown): unknown {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return value
}

function coerceBool(value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'boolean') return value
  if (typeof value !== 'string') return value
  const text = value.trim().toLowerCase()
  if (text === 'true') return true
  if (text === 'false') return false
  return value
}
