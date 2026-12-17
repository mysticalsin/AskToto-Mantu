/**
 * diagnostics-zip.ts: one ZIP file of the redacted diagnostics, so a developer can retrace a crash from a single
 * attachment. Two layers. `buildZip` is a small pure ZIP writer (local headers, central directory, end record,
 * deflate, CRC-32, UTF-8 names, no zip64). `buildDiagnosticsZip` turns the files the diagnostics bundle already
 * collected and redacted into that zip, cutting long logs to their newest part and adding a MANIFEST and a README.
 *
 * Deflate runs on the libuv thread pool, so building the zip never blocks the main process. Nothing here reads the disk. The input is the already-redacted file list, so the zip can never hold more than the
 * folder export does: no meeting transcripts, no .brain, no wiki mirror, no settings.json and no minidumps (they hold
 * process memory; the README lists their names and sizes only).
 */
import { promisify } from 'node:util'
import { crc32, deflateRaw } from 'node:zlib'
import type { FeedbackReport } from '@shared/feedback-contract'
import { diagnosticsZipName } from '@shared/feedback-ipc'
import { DIAGNOSTICS_MANIFEST_NAME } from './diagnostics-bundle'
import { addRedactionCounts, zeroRedactionCounts, type RedactionCounts } from './diagnostics-redaction'

export interface ZipEntry {
  name: string
  data: Buffer | string
  mtime?: Date
}

export const DIAGNOSTICS_ZIP_FILE_TAIL_BYTES = 8 * 1024 * 1024
/** Uncompressed bytes of log text across the zip. Text deflates roughly tenfold, so this keeps the zip small. */
export const DIAGNOSTICS_ZIP_TOTAL_BYTES = 24 * 1024 * 1024
export const DIAGNOSTICS_ZIP_MAX_BYTES = 5 * 1024 * 1024
export const DIAGNOSTICS_README_NAME = 'README.txt'

const deflateAsync = promisify(deflateRaw)

const ZIP32_MAX = 0xffffffff
const ZIP_MAX_ENTRIES = 0xffff
const SMALLEST_SHRUNK_CAP = 1024
const UTF8_FLAG = 0x0800

export { diagnosticsZipName }

/** A relative, forward-slash path with no `.`/`..` segments, no drive letter and no control characters. */
export function isSafeZipName(name: string): boolean {
  if (name.length === 0 || Buffer.byteLength(name, 'utf8') > 0xffff) return false
  for (let i = 0; i < name.length; i += 1) {
    const c = name.charCodeAt(i)
    if (c < 0x20 || c === 0x7f || c === 0x5c) return false
  }
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  return name.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function dosStamp(mtime: Date | undefined): { time: number; date: number } {
  const d = mtime ?? new Date()
  const year = d.getFullYear()
  if (!Number.isFinite(year) || year < 1980) return { time: 0, date: (1 << 5) | 1 }
  const y = Math.min(year, 2107) - 1980
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: (y << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

/** A standard ZIP archive. Throws on an unsafe or duplicate name and when the archive would need zip64. */
export async function buildZip(entries: ZipEntry[], opts: { maxTotalBytes?: number } = {}): Promise<Buffer> {
  const limit = opts.maxTotalBytes ?? ZIP32_MAX
  if (entries.length > ZIP_MAX_ENTRIES)
    throw new Error(`zip: too many entries (${entries.length}, max ${ZIP_MAX_ENTRIES})`)
  const seen = new Set<string>()
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    if (!isSafeZipName(entry.name)) throw new Error(`zip: unsafe entry name ${JSON.stringify(entry.name)}`)
    if (seen.has(entry.name)) throw new Error(`zip: duplicate entry name ${JSON.stringify(entry.name)}`)
    seen.add(entry.name)
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data
    if (raw.length > ZIP32_MAX) throw new Error('zip: entry too large for a non-zip64 archive')
    const deflated = raw.length > 0 ? await deflateAsync(raw) : raw
    const stored = deflated.length >= raw.length
    const body = stored ? raw : deflated
    const method = stored ? 0 : 8
    const name = Buffer.from(entry.name, 'utf8')
    const { time, date } = dosStamp(entry.mtime)
    const crc = crc32(raw) >>> 0

    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(UTF8_FLAG, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    name.copy(local, 30)

    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(UTF8_FLAG, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    name.copy(central, 46)

    locals.push(local, body)
    centrals.push(central)
    offset += local.length + body.length
    if (offset > limit) throw new Error('zip: archive too large')
  }
  const directory = Buffer.concat(centrals)
  if (offset + directory.length + 22 > limit) throw new Error('zip: archive too large')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

export interface DiagnosticsZipInput {
  /** Already redacted. The MANIFEST of the folder export is not a file here: the zip writes its own. */
  files: { name: string; bytes: Buffer }[]
  redactions: Record<string, RedactionCounts>
  app: { version: string; platform: string; arch: string; packaged: boolean }
  report: { reportId: string; ticketId: string; kind: string; createdAt: string; crash: FeedbackReport['crash'] }
  now?: () => Date
}

export interface DiagnosticsZipLimits {
  fileTailBytes?: number
  totalBytes?: number
  maxZipBytes?: number
}

export interface DiagnosticsZipEntryInfo {
  name: string
  bytes: number
  redactions: number
  truncated: boolean
}

export interface DiagnosticsZip {
  name: string
  bytes: Buffer
  entries: DiagnosticsZipEntryInfo[]
  /** Why the zip holds less than the logs on disk. Null when nothing was cut or left out. */
  note: string | null
}

interface Planned {
  name: string
  data: Buffer
  originalBytes: number
  truncated: boolean
  redactions: number
}

function sumCounts(counts: RedactionCounts | undefined): number {
  return counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0
}

/** Crash records first, then the small state files, then the logs by how often they explain a failure. */
function rank(name: string): number {
  if (/^crash-/.test(name)) return 0
  if (/\.jsonl?$/.test(name)) return 1
  if (name === 'main.log') return 2
  if (name === 'audit.log') return 3
  if (/^stall-sample-/.test(name)) return 4
  return 5
}

/** The newest `budget` bytes, starting on a whole UTF-8 character and, when it can, on a whole line. */
function newest(bytes: Buffer, budget: number): Buffer {
  if (bytes.length <= budget) return bytes
  let start = bytes.length - budget
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1
  const firstBreak = bytes.indexOf(0x0a, start)
  if (firstBreak !== -1 && firstBreak - start < 2048 && firstBreak + 1 < bytes.length) start = firstBreak + 1
  return bytes.subarray(start)
}

function plan(
  files: { name: string; bytes: Buffer }[],
  redactions: Record<string, RedactionCounts>,
  fileCap: number,
  totalCap: number
): { kept: Planned[]; omitted: string[] } {
  const kept: Planned[] = []
  const omitted: string[] = []
  let remaining = totalCap
  for (const file of files) {
    if (remaining <= 0 && file.bytes.length > 0) {
      omitted.push(file.name)
      continue
    }
    const tail = newest(file.bytes, Math.min(fileCap, remaining))
    const truncated = tail.length < file.bytes.length
    remaining -= tail.length
    const marker = truncated
      ? Buffer.from(`[metis: truncated, kept the newest ${tail.length} of ${file.bytes.length} bytes]\n`, 'utf8')
      : null
    kept.push({
      name: file.name,
      data: marker ? Buffer.concat([marker, tail]) : tail,
      originalBytes: file.bytes.length,
      truncated,
      redactions: sumCounts(redactions[file.name])
    })
  }
  return { kept, omitted }
}

function manifestText(
  input: DiagnosticsZipInput,
  kept: Planned[],
  omitted: string[],
  redactions: Record<string, RedactionCounts>
): string {
  const totals = zeroRedactionCounts()
  for (const file of kept) addRedactionCounts(totals, redactions[file.name] ?? zeroRedactionCounts())
  const total = Object.values(totals).reduce((a, b) => a + b, 0)
  return [
    'Métis diagnostics zip',
    `exported: ${(input.now ?? ((): Date => new Date()))().toISOString()}`,
    `version: ${input.app.version}`,
    `platform: ${input.app.platform} ${input.app.arch}`,
    `packaged: ${input.app.packaged}`,
    `report: ${input.report.reportId} (${input.report.ticketId})`,
    '',
    `files (${kept.length}):`,
    ...kept.map(
      (file) =>
        `  ${file.name}  ${file.data.length} bytes, ${file.redactions} redacted` +
        (file.truncated ? `, truncated: newest part of ${file.originalBytes} bytes` : '')
    ),
    ...(omitted.length > 0 ? ['', `omitted (size limit): ${omitted.join(', ')}`] : []),
    '',
    `redactions: ${total} (secrets ${totals.secret}, emails ${totals.email}, home paths ${totals['home-path']}, url credentials ${totals['url-credential']}, content fields ${totals['content-field']})`,
    'Redaction counts are taken over each whole file, before any cut to its newest part.',
    '',
    'Deliberately NOT included: meeting transcripts, the .brain/ knowledge store, the wiki mirror,',
    'settings.json and crash minidumps. This zip is for diagnosing the app, never for moving content.'
  ].join('\n')
}

function readmeText(input: DiagnosticsZipInput): string {
  const { app, report } = input
  const crash = report.crash
  const crashLine = crash
    ? `prevShutdown=${crash.prevShutdown}, earlyDeath=${crash.earlyDeath}, consecutive=${crash.consecutive}, crashLogs=${crash.crashLogs}, minidumps=${crash.dumps.length}`
    : 'none recorded'
  return [
    `Métis diagnostics for ${report.ticketId}`,
    '',
    `Report id: ${report.reportId}`,
    `Kind: ${report.kind}`,
    `Created: ${report.createdAt}`,
    `App: Métis ${app.version} (${app.platform}/${app.arch}, packaged=${app.packaged})`,
    `Crash state: ${crashLine}`,
    ...(crash && crash.dumps.length > 0
      ? ['Minidumps on the reporter machine (names and sizes only, the files are not in this zip):']
      : []),
    ...(crash?.dumps ?? []).map((dump) => `  ${dump.name}  ${dump.bytes} bytes  ${dump.mtime}`),
    '',
    'Where to start:',
    '  crash-*.log        what the app wrote when the last run did not end cleanly',
    '  main.log           the main process log, newest lines last',
    '  audit.log          hash-chained audit trail (node scripts/verify-audit-log.mjs checks it)',
    '  responsiveness-report.json, crash-state.json, boot-incomplete.json   stalls and boot state',
    '  MANIFEST.txt       every file here, its size, its redaction count and any cut',
    '',
    'A log that starts with "[metis: truncated" was cut to its newest part to keep the zip small.',
    'Everything passed the redaction gate (secrets, emails, home paths, URL credentials, content fields).',
    '',
    'Not included, on purpose: meeting transcripts and meeting content, the .brain/ knowledge store, the wiki mirror,',
    'settings.json, and crash minidumps (they hold process memory).'
  ].join('\n')
}

/**
 * The zip for one report. Null when there is no file to attach, or when even the shortest cut does not fit the size
 * limit (the report then goes without it and the plain log attachment still carries the tail).
 */
export async function buildDiagnosticsZip(
  input: DiagnosticsZipInput,
  limits: DiagnosticsZipLimits = {}
): Promise<DiagnosticsZip | null> {
  const files = input.files
    .filter(
      (file) =>
        isSafeZipName(file.name) && file.name !== DIAGNOSTICS_MANIFEST_NAME && file.name !== DIAGNOSTICS_README_NAME
    )
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
  if (files.length === 0) return null
  const baseFile = limits.fileTailBytes ?? DIAGNOSTICS_ZIP_FILE_TAIL_BYTES
  const baseTotal = limits.totalBytes ?? DIAGNOSTICS_ZIP_TOTAL_BYTES
  const maxZip = limits.maxZipBytes ?? DIAGNOSTICS_ZIP_MAX_BYTES
  const mtime = (input.now ?? ((): Date => new Date()))()
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const shrink = (cap: number): number =>
      attempt === 0 ? cap : Math.max(SMALLEST_SHRUNK_CAP, Math.floor(cap / 2 ** attempt))
    const { kept, omitted } = plan(files, input.redactions, shrink(baseFile), shrink(baseTotal))
    const manifest = manifestText(input, kept, omitted, input.redactions)
    const readme = readmeText(input)
    const bytes = await buildZip([
      ...kept.map((file) => ({ name: file.name, data: file.data, mtime })),
      { name: DIAGNOSTICS_MANIFEST_NAME, data: manifest, mtime },
      { name: DIAGNOSTICS_README_NAME, data: readme, mtime }
    ])
    if (bytes.length > maxZip) continue
    const cut = kept.some((file) => file.truncated) || omitted.length > 0
    return {
      name: diagnosticsZipName(input.report.ticketId),
      bytes,
      entries: [
        ...kept.map((file) => ({
          name: file.name,
          bytes: file.data.length,
          redactions: file.redactions,
          truncated: file.truncated
        })),
        {
          name: DIAGNOSTICS_MANIFEST_NAME,
          bytes: Buffer.byteLength(manifest, 'utf8'),
          redactions: 0,
          truncated: false
        },
        { name: DIAGNOSTICS_README_NAME, bytes: Buffer.byteLength(readme, 'utf8'), redactions: 0, truncated: false }
      ],
      note: cut ? 'Long logs were cut to their newest part so the zip stays small.' : null
    }
  }
  return null
}
