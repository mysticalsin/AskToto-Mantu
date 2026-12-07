import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { DataFileError, MAX_DATA_BYTES, MAX_DATA_ROWS, assertDataPath, createFileSource } from '../src/file-source'
import { SERVER_ENTRY, buildServer, childEnv, runUntilExit } from './helpers'

const header = 'id,client,project,sector,country,year,topics,summary,outcome,fictitious'

function dir(): string {
  return mkdtempSync(path.join(tmpdir(), 'spotlight-ref-'))
}

function csvFile(name: string, body: string): string {
  const file = path.join(dir(), name)
  writeFileSync(file, body)
  return file
}

describe('assertDataPath', () => {
  it('requires an absolute path and rejects parent segments on posix and win32', () => {
    expect(assertDataPath('/tmp/refs.json', 'linux')).toBe('/tmp/refs.json')
    expect(() => assertDataPath('fixtures/refs.json', 'linux')).toThrow(/absolute/)
    expect(() => assertDataPath('/tmp/a/../secret.json', 'linux')).toThrow(/parent/)
    expect(assertDataPath('C:\\refs\\data.json', 'win32')).toBe('C:\\refs\\data.json')
    expect(() => assertDataPath('refs\\data.json', 'win32')).toThrow(/absolute/)
    expect(() => assertDataPath('\\\\server\\share\\a.json', 'win32')).toThrow(/absolute/)
    expect(() => assertDataPath('C:\\refs\\..\\secret.json', 'win32')).toThrow(/parent/)
    expect(() => assertDataPath('/tmp/refs.json', 'win32')).toThrow(/absolute/)
    expect(() => assertDataPath('//srv/share/a.json', 'linux')).toThrow(/absolute/)
    expect(() => assertDataPath('/tmp/foo\nbar.json', 'linux')).toThrow(/absolute/)
  })
})

describe('JSON and CSV loaders', () => {
  it('loads a JSON array and a quoted CSV, and skips invalid rows without logging their text', () => {
    const folder = dir()
    const jsonPath = path.join(folder, 'refs.json')
    const canary = 'CANARY-ROW-ZXQ-991'
    writeFileSync(
      jsonPath,
      JSON.stringify([
        {
          id: 'kept-1',
          client: 'Kept Client',
          project: 'Kept project',
          sector: 'logistics',
          country: 'Norway',
          year: 2024,
          topics: ['warehouse automation'],
          summary: 'Kept summary',
          outcome: 'Kept outcome',
          fictitious: true
        },
        {
          id: 'bad-year',
          client: canary,
          project: 'Bad',
          sector: 'logistics',
          country: 'Norway',
          year: 'nope',
          topics: ['approvals'],
          summary: canary,
          outcome: 'nope',
          fictitious: true
        },
        {
          id: 'kept-1',
          client: 'Duplicate',
          project: 'Dup',
          sector: 'x',
          country: 'x',
          year: 2020,
          topics: ['a'],
          summary: 's',
          outcome: 'o'
        }
      ])
    )
    const logs: string[] = []
    const loaded = createFileSource(jsonPath, (line) => logs.push(line))
    expect(loaded.loaded).toBe(1)
    expect(loaded.skipped).toBe(2)
    expect(logs.join('\n')).toContain('skipped invalid rows n=2')
    expect(logs.join('\n')).not.toContain(canary)
    expect(logs.join('\n')).not.toContain('Duplicate')

    const csvPath = csvFile(
      'refs.csv',
      [
        header,
        'csv-1,Pebblewick Transit,Night tram,transit,Chile,2022,night service;tram roster,' +
          '"A quoted, summary",On time,true',
        `csv-bad,${canary},Bad,transit,Chile,nope,topic,${canary},nope,true`,
        'csv-bidi,Cinderwell\u202e Civic,Permit,civic,Portugal,2021,approvals,Summary,Outcome,true'
      ].join('\n')
    )
    const csvLogs: string[] = []
    const csv = createFileSource(csvPath, (line) => csvLogs.push(line))
    expect(csv.loaded).toBe(2)
    expect(csv.skipped).toBe(1)
    expect(csvLogs.join('\n')).not.toContain(canary)
    return csv.source.get('csv-bidi').then((row) => {
      expect(row?.client).toBe('Cinderwell Civic')
      expect(row?.client).not.toContain('\u202e')
    })
  })

  it('accepts a CSV header in any case and a TRUE fictitious flag', async () => {
    const file = csvFile(
      'caps.csv',
      [
        'ID,Client,Project,Sector,Country,Year,Topics,Summary,Outcome,Fictitious',
        'cap-1,Pebblewick Transit,Night tram,transit,Chile,2022,night service,Summary,Outcome,TRUE'
      ].join('\n')
    )
    const loaded = createFileSource(file, () => undefined)
    expect(loaded.loaded).toBe(1)
    const row = await loaded.source.get('cap-1')
    expect(row?.client).toBe('Pebblewick Transit')
    expect(row?.topics).toEqual(['night service'])
    expect(row?.fictitious).toBe(true)
  })

  it('strips control characters from an otherwise valid JSON row', async () => {
    const file = path.join(dir(), 'clean.json')
    writeFileSync(
      file,
      JSON.stringify([
        {
          id: 'clean-1',
          client: 'Ald\u0007ermoor Logistics',
          project: 'Yard',
          sector: 'logistics',
          country: 'Norway',
          year: 2024,
          topics: ['approvals'],
          summary: 'Summary',
          outcome: 'Outcome'
        }
      ])
    )
    const row = await createFileSource(file, () => undefined).source.get('clean-1')
    expect(row?.client).toBe('Aldermoor Logistics')
  })

  it('refuses a non-array, a missing file, and an empty file', () => {
    const folder = dir()
    const objectFile = path.join(folder, 'object.json')
    writeFileSync(objectFile, '{}')
    expect(() => createFileSource(objectFile, () => undefined)).toThrow(DataFileError)
    expect(() => createFileSource(objectFile, () => undefined)).toThrow(/JSON array or CSV/)
    const missing = path.join(folder, 'missing.json')
    expect(() => createFileSource(missing, () => undefined)).toThrow(/data file missing/)
    const empty = path.join(folder, 'empty.json')
    writeFileSync(empty, '   ')
    expect(() => createFileSource(empty, () => undefined)).toThrow(/JSON array or CSV/)
  })

  it('refuses a file over 20 MB and a table over 50000 rows', () => {
    const folder = dir()
    const big = path.join(folder, 'big.json')
    writeFileSync(big, Buffer.alloc(MAX_DATA_BYTES + 1, 0x61))
    expect(() => createFileSource(big, () => undefined)).toThrow(/larger than 20 MB/)
    const wide = path.join(folder, 'wide.csv')
    const lines = [header]
    for (let i = 0; i < MAX_DATA_ROWS + 1; i++) lines.push(`r${i},C,P,S,Country,2024,topic,Summary,Outcome`)
    writeFileSync(wide, lines.join('\n'))
    expect(() => createFileSource(wide, () => undefined)).toThrow(/50000/)
  })
})

describe('process exit codes', () => {
  beforeAll(() => {
    buildServer()
  })

  it('exits 2 with an empty stdout when the file is missing, relative, too big, or too long', async () => {
    const folder = dir()
    const missing = await runUntilExit(childEnv({ SPOTLIGHT_REF_DATA: path.join(folder, 'missing.json') }))
    expect(missing.code).toBe(2)
    expect(missing.stdout).toBe('')
    expect(missing.stderr).toContain('spotlight-ref: refused: data file missing')

    const relative = await runUntilExit(childEnv({ SPOTLIGHT_REF_DATA: 'fixtures/CANARY-REL-991.json' }))
    expect(relative.code).toBe(2)
    expect(relative.stdout).toBe('')
    expect(relative.stderr).toContain('absolute')
    expect(relative.stderr).not.toContain('CANARY-REL-991')

    const parent = await runUntilExit(childEnv({ SPOTLIGHT_REF_DATA: `${folder}/a/../secret.json` }))
    expect(parent.code).toBe(2)
    expect(parent.stderr).toContain('parent')

    const big = path.join(folder, 'big.json')
    writeFileSync(big, Buffer.alloc(MAX_DATA_BYTES + 1, 0x61))
    const sized = await runUntilExit(childEnv({ SPOTLIGHT_REF_DATA: big }))
    expect(sized.code).toBe(2)
    expect(sized.stdout).toBe('')
    expect(sized.stderr).toContain('larger than 20 MB')

    const wide = path.join(folder, 'wide.csv')
    const lines = [header]
    for (let i = 0; i < MAX_DATA_ROWS + 1; i++) lines.push(`r${i},C,P,S,Country,2024,topic,Summary,Outcome`)
    writeFileSync(wide, lines.join('\n'))
    const rows = await runUntilExit(childEnv({ SPOTLIGHT_REF_DATA: wide }))
    expect(rows.code).toBe(2)
    expect(rows.stderr).toContain('50000')
    expect(SERVER_ENTRY.endsWith(`${path.sep}dist${path.sep}server.mjs`)).toBe(true)
  })
})
