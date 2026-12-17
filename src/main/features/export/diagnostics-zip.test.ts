import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { collectDiagnosticsBundle, DIAGNOSTICS_MANIFEST_NAME } from './diagnostics-bundle'
import {
  buildDiagnosticsZip,
  buildZip,
  diagnosticsZipName,
  isSafeZipName,
  type DiagnosticsZipInput
} from './diagnostics-zip'

/** An independent CRC-32 (table form), so the test does not trust the code under test or zlib to grade itself. */
const CRC_TABLE = ((): number[] => {
  const table: number[] = []
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table.push(c >>> 0)
  }
  return table
})()

function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

interface ParsedEntry {
  name: string
  flags: number
  method: number
  dosTime: number
  dosDate: number
  data: Buffer
}

/** Reads the archive the way unzip does: end record, central directory, then each local header. */
function parseZip(buf: Buffer): ParsedEntry[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  expect(eocd).toBeGreaterThanOrEqual(0)
  const total = buf.readUInt16LE(eocd + 10)
  expect(buf.readUInt16LE(eocd + 8)).toBe(total)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  expect(cdOffset + cdSize).toBe(eocd)
  expect(buf.readUInt16LE(eocd + 20)).toBe(0)
  const out: ParsedEntry[] = []
  let p = cdOffset
  for (let i = 0; i < total; i += 1) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50)
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const compressedSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    expect(buf.readUInt32LE(localOffset)).toBe(0x04034b50)
    expect(buf.readUInt16LE(localOffset + 6)).toBe(flags)
    expect(buf.readUInt32LE(localOffset + 14)).toBe(crc)
    expect(buf.readUInt32LE(localOffset + 18)).toBe(compressedSize)
    expect(buf.readUInt32LE(localOffset + 22)).toBe(size)
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    expect(buf.toString('utf8', localOffset + 30, localOffset + 30 + localNameLen)).toBe(name)
    const start = localOffset + 30 + localNameLen + localExtraLen
    const stored = buf.subarray(start, start + compressedSize)
    expect([0, 8]).toContain(method)
    const data = method === 8 ? inflateRawSync(stored) : Buffer.from(stored)
    expect(data.length).toBe(size)
    expect(crc32(data)).toBe(crc)
    out.push({
      name,
      flags,
      method,
      dosTime: buf.readUInt16LE(localOffset + 10),
      dosDate: buf.readUInt16LE(localOffset + 12),
      data
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

function textOf(entries: ParsedEntry[], name: string): string {
  const found = entries.find((entry) => entry.name === name)
  expect(found, `entry ${name}`).toBeDefined()
  return found?.data.toString('utf8') ?? ''
}

function pseudoRandom(length: number, seed = 7): Buffer {
  const out = Buffer.alloc(length)
  let state = seed
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    out[i] = state >>> 24
  }
  return out
}

describe('buildZip', () => {
  it('PLATFORM-AC-33: round-trips every entry byte for byte, with CRC and sizes in both headers', async () => {
    const text = 'line of a log\n'.repeat(500)
    const noise = pseudoRandom(3000)
    const zip = await buildZip([
      { name: 'main.log', data: text },
      { name: 'noise.bin', data: noise },
      { name: 'dir/nested.txt', data: Buffer.from('nested') }
    ])
    const parsed = parseZip(zip)
    expect(parsed.map((entry) => entry.name)).toEqual(['main.log', 'noise.bin', 'dir/nested.txt'])
    expect(parsed[0].data.toString('utf8')).toBe(text)
    expect(parsed[0].method).toBe(8)
    expect(parsed[1].data.equals(noise)).toBe(true)
    expect(parsed[2].data.toString('utf8')).toBe('nested')
  })

  it('PLATFORM-AC-33: writes UTF-8 names with the language-encoding flag', async () => {
    const parsed = parseZip(await buildZip([{ name: 'Métis.log', data: 'ok' }]))
    expect(parsed[0].name).toBe('Métis.log')
    expect(parsed[0].flags & 0x0800).toBe(0x0800)
  })

  it('PLATFORM-AC-33: keeps an empty file as a zero-length entry with CRC 0', async () => {
    const parsed = parseZip(
      await buildZip([
        { name: 'empty.log', data: '' },
        { name: 'after.log', data: 'x' }
      ])
    )
    expect(parsed[0].data.length).toBe(0)
    expect(parsed[1].data.toString('utf8')).toBe('x')
  })

  it('PLATFORM-AC-33: stores the modified time as a DOS date and time', async () => {
    const parsed = parseZip(await buildZip([{ name: 'a.log', data: 'x', mtime: new Date(2026, 11, 17, 10, 30, 12) }]))
    const { dosDate, dosTime } = parsed[0]
    expect((dosDate >> 9) + 1980).toBe(2026)
    expect((dosDate >> 5) & 0x0f).toBe(12)
    expect(dosDate & 0x1f).toBe(17)
    expect(dosTime >> 11).toBe(10)
    expect((dosTime >> 5) & 0x3f).toBe(30)
    expect((dosTime & 0x1f) * 2).toBe(12)
  })

  it('PLATFORM-AC-33: refuses path traversal, absolute paths, odd separators and duplicate names', async () => {
    for (const name of [
      '../x.log',
      'a/../b.log',
      '/etc/passwd',
      'C:\\Windows\\x.log',
      'C:x.log',
      'a\\b.log',
      '',
      './a.log',
      'a//b.log',
      'bad\0name'
    ]) {
      expect(isSafeZipName(name), JSON.stringify(name)).toBe(false)
      await expect(buildZip([{ name, data: 'x' }]), JSON.stringify(name)).rejects.toThrow(/unsafe/i)
    }
    expect(isSafeZipName('Métis.log')).toBe(true)
    expect(isSafeZipName('dir/ok.log')).toBe(true)
    await expect(
      buildZip([
        { name: 'a.log', data: '1' },
        { name: 'a.log', data: '2' }
      ])
    ).rejects.toThrow(/duplicate/i)
  })

  it('PLATFORM-AC-33: refuses more than 65535 entries and anything past the 32-bit zip limit', async () => {
    const many = Array.from({ length: 65_536 }, (_, i) => ({ name: `f${i}.log`, data: '' }))
    await expect(buildZip(many)).rejects.toThrow(/entries/i)
    await expect(buildZip([{ name: 'a.log', data: 'x'.repeat(1000) }], { maxTotalBytes: 100 })).rejects.toThrow(
      /too large/i
    )
  })
})

const INPUT: DiagnosticsZipInput = {
  files: [],
  redactions: {},
  app: { version: '2.31.0', platform: 'win32', arch: 'x64', packaged: true },
  report: {
    reportId: 'a1b2c3d4-1111-4111-8111-111111111111',
    ticketId: 'MFB-A1B2C3D4',
    kind: 'crash',
    createdAt: '2026-12-17T15:00:00.000Z',
    crash: {
      prevShutdown: 'unclean',
      earlyDeath: true,
      consecutive: 2,
      crashLogs: 1,
      dumps: [{ name: 'abc123.dmp', bytes: 52_428_800, mtime: '2026-12-17T14:59:00.000Z' }]
    }
  },
  now: () => new Date('2026-12-17T15:00:01.000Z')
}

function logLines(count: number): Buffer {
  return Buffer.from(Array.from({ length: count }, (_, i) => `2026-12-17 line ${i}`).join('\n') + '\n')
}

describe('buildDiagnosticsZip', () => {
  it('PLATFORM-AC-33: names the zip after the ticket and returns null when there is nothing to attach', async () => {
    expect(diagnosticsZipName('MFB-A1B2C3D4')).toBe('diagnostics-MFB-A1B2C3D4.zip')
    expect(await buildDiagnosticsZip(INPUT)).toBeNull()
  })

  it('PLATFORM-AC-33: holds the files plus a MANIFEST and a developer README with version, platform, ids and crash state', async () => {
    const zip = await buildDiagnosticsZip({
      ...INPUT,
      files: [
        { name: 'main.log', bytes: Buffer.from('booted\n') },
        { name: 'crash-1.log', bytes: Buffer.from('stack\n') }
      ],
      redactions: {
        'main.log': { secret: 1, email: 2, 'home-path': 0, 'url-credential': 0, 'content-field': 0 }
      }
    })
    expect(zip?.name).toBe('diagnostics-MFB-A1B2C3D4.zip')
    const parsed = parseZip(zip?.bytes ?? Buffer.alloc(0))
    expect(parsed.map((entry) => entry.name).sort()).toEqual(['MANIFEST.txt', 'README.txt', 'crash-1.log', 'main.log'])
    expect(zip?.entries.find((entry) => entry.name === 'main.log')).toEqual({
      name: 'main.log',
      bytes: 7,
      redactions: 3,
      truncated: false
    })
    const readme = textOf(parsed, 'README.txt')
    expect(readme).toContain('2.31.0')
    expect(readme).toContain('win32')
    expect(readme).toContain('a1b2c3d4-1111-4111-8111-111111111111')
    expect(readme).toContain('MFB-A1B2C3D4')
    expect(readme).toContain('prevShutdown=unclean')
    expect(readme).toContain('abc123.dmp')
    expect(readme).toMatch(/minidump/i)
    expect(readme).toMatch(/not included/i)
    const manifest = textOf(parsed, DIAGNOSTICS_MANIFEST_NAME)
    expect(manifest).toContain('main.log')
    expect(manifest).toContain('redactions: 3')
    expect(manifest).toMatch(/NOT included/)
    expect(manifest).toContain('settings.json')
    expect(parsed.some((entry) => /\.dmp$/.test(entry.name))).toBe(false)
  })

  it('PLATFORM-AC-33: keeps only the newest part of a long log and says so in the MANIFEST', async () => {
    const big = logLines(2000)
    const zip = await buildDiagnosticsZip(
      { ...INPUT, files: [{ name: 'main.log', bytes: big }] },
      { fileTailBytes: 500 }
    )
    const parsed = parseZip(zip?.bytes ?? Buffer.alloc(0))
    const kept = textOf(parsed, 'main.log')
    expect(kept.startsWith('[metis: truncated')).toBe(true)
    expect(kept.endsWith('line 1999\n')).toBe(true)
    expect(kept.length).toBeLessThan(700)
    expect(kept).not.toContain('line 0\n')
    expect(textOf(parsed, 'MANIFEST.txt')).toMatch(/main\.log[^\n]*truncated/)
    expect(zip?.entries.find((entry) => entry.name === 'main.log')?.truncated).toBe(true)
    expect(zip?.note).toMatch(/cut|newest/i)
  })

  it('PLATFORM-AC-33: lists a file left out by the total cap instead of dropping it silently', async () => {
    const zip = await buildDiagnosticsZip(
      {
        ...INPUT,
        files: [
          { name: 'zzz.log', bytes: logLines(40) },
          { name: 'main.log', bytes: logLines(40) }
        ]
      },
      // Exactly the first file's size: a smaller cap cuts it back to a line break and leaves spare bytes for the next.
      { totalBytes: logLines(40).length }
    )
    const parsed = parseZip(zip?.bytes ?? Buffer.alloc(0))
    expect(parsed.some((entry) => entry.name === 'main.log')).toBe(true)
    expect(parsed.some((entry) => entry.name === 'zzz.log')).toBe(false)
    expect(textOf(parsed, 'MANIFEST.txt')).toMatch(/omitted[^]*zzz\.log/)
  })

  it('PLATFORM-AC-33: shrinks the logs until the zip fits the size limit', async () => {
    const zip = await buildDiagnosticsZip(
      { ...INPUT, files: [{ name: 'main.log', bytes: pseudoRandom(40_000) }] },
      { fileTailBytes: 40_000, maxZipBytes: 20_000 }
    )
    expect(zip).not.toBeNull()
    expect(zip?.bytes.length ?? Infinity).toBeLessThanOrEqual(20_000)
    expect(zip?.entries.find((entry) => entry.name === 'main.log')?.truncated).toBe(true)
  })

  it('PLATFORM-AC-33: skips a file with an unsafe name instead of failing the whole report', async () => {
    const zip = await buildDiagnosticsZip({
      ...INPUT,
      files: [
        { name: '../evil.log', bytes: Buffer.from('x') },
        { name: 'main.log', bytes: Buffer.from('ok') }
      ]
    })
    const names = parseZip(zip?.bytes ?? Buffer.alloc(0)).map((entry) => entry.name)
    expect(names).toContain('main.log')
    expect(names).not.toContain('../evil.log')
  })
})

describe('diagnostics zip privacy', () => {
  let userData = ''
  afterEach(async () => {
    if (userData) await rm(userData, { recursive: true, force: true })
  })

  it('PLATFORM-AC-34: no meeting words, email, key, home path, settings, minidump or transcript reaches the zip', async () => {
    userData = await mkdtemp(join(tmpdir(), 'metis-diag-zip-'))
    const key = 'sk-' + 'a'.repeat(32)
    await mkdir(join(userData, 'logs'), { recursive: true })
    await writeFile(
      join(userData, 'logs', 'audit.log'),
      JSON.stringify({ ts: '2026-12-17T10:00:00Z', event: 'ask.done', transcript: 'we agreed to fire Dana' }) + '\n'
    )
    await writeFile(
      join(userData, 'logs', 'main.log'),
      `sync failed for jane.doe@example.com key ${key} at /Users/janedoe/Library/x.js\n`
    )
    await writeFile(join(userData, 'crash-1.log'), 'stack Bearer ' + 'z'.repeat(30))
    await writeFile(join(userData, 'settings.json'), '{"SETTINGS_MARKER":"plain settings value"}')
    await mkdir(join(userData, 'crashDumps'), { recursive: true })
    await writeFile(join(userData, 'crashDumps', 'abc123.dmp'), 'DUMP_MEMORY_MARKER')
    await mkdir(join(userData, 'meetings'), { recursive: true })
    await writeFile(join(userData, 'meetings', 'standup.md'), 'TRANSCRIPT_MARKER budget cuts')
    await mkdir(join(userData, '.brain'), { recursive: true })
    await writeFile(join(userData, '.brain', 'index.json'), '{"BRAIN_MARKER":1}')

    const bundle = await collectDiagnosticsBundle({
      userData,
      version: '2.31.0',
      platform: 'win32',
      arch: 'x64',
      packaged: true
    })
    const zip = await buildDiagnosticsZip({
      ...INPUT,
      files: bundle.entries.filter((entry) => entry.name !== DIAGNOSTICS_MANIFEST_NAME),
      redactions: bundle.redactions
    })
    const parsed = parseZip(zip?.bytes ?? Buffer.alloc(0))
    const all = parsed.map((entry) => `${entry.name}\n${entry.data.toString('utf8')}`).join('\n')
    expect(all).not.toMatch(
      /Dana|jane\.doe|janedoe|sk-aaaa|zzzzzzzz|SETTINGS_MARKER|plain settings|DUMP_MEMORY|TRANSCRIPT_MARKER|BRAIN_MARKER|budget cuts/
    )
    expect(all).toContain('ask.done')
    const names = parsed.map((entry) => entry.name)
    expect(names).not.toContain('settings.json')
    expect(names.some((name) => /\.dmp$|^crashDumps|^meetings|^\.brain/.test(name))).toBe(false)
    expect(names).toEqual(
      expect.arrayContaining(['main.log', 'audit.log', 'crash-1.log', 'MANIFEST.txt', 'README.txt'])
    )
    const main = zip?.entries.find((entry) => entry.name === 'main.log')
    expect(main?.redactions).toBeGreaterThanOrEqual(3)
  })
})
