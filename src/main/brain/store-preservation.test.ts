import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema } from '@shared/brain'

vi.mock('electron')

const unavailable = vi.hoisted(() => ({ statSuffix: '', readSuffix: '' }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      if (unavailable.statSuffix && String(args[0]).replace(/\\/g, '/').endsWith(unavailable.statSuffix)) {
        const error = new Error('EIO: synthetic cloud metadata unavailable') as NodeJS.ErrnoException
        error.code = 'EIO'
        throw error
      }
      return actual.statSync(...args)
    }
  }
})

vi.mock('../transcripts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../transcripts')>()
  return {
    ...actual,
    readSavedFile: (path: string): string => {
      if (unavailable.readSuffix && path.replace(/\\/g, '/').endsWith(unavailable.readSuffix)) {
        const error = new Error('EIO: synthetic cloud content unavailable') as NodeJS.ErrnoException
        error.code = 'EIO'
        throw error
      }
      return actual.readSavedFile(path)
    }
  }
})

const { mergeExtraction, whenIndexWritesSettle } = await import('./ingest')
const { brainDir, readAccount, readGraph, readIndex, writeGraph, writeIndex } = await import('./store')

const extraction = () => MeetingExtractionSchema.parse({
  title24: 'Synthetic status',
  account: {
    name: 'Mirage Cartography LLC',
    sector: 'other',
    sector_confidence: 'INFERRED',
    confidence: 'EXTRACTED'
  }
})
const first = { file: 'synthetic-1.md', date: '2026-01-01', title: 'Synthetic status' }
const second = { file: 'synthetic-2.md', date: '2026-01-02', title: 'Synthetic follow-up' }
const accountSuffix = '/entities/account/mirage-cartography-llc.json'

describe('MQA-393 — existing Brain files survive cloud hydration failures', () => {
  let folder: string
  let settings: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-store-preservation-'))
    settings = { meetingsFolder: folder } as Settings
    unavailable.statSuffix = ''
    unavailable.readSuffix = ''
  })

  afterEach(async () => {
    unavailable.statSuffix = ''
    unavailable.readSuffix = ''
    await whenIndexWritesSettle()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('treats a genuinely missing graph and account as empty, allowing first-time creation', async () => {
    expect(readGraph(settings).nodes).toEqual([])
    expect(readAccount(settings, 'mirage-cartography-llc')).toBeNull()

    await mergeExtraction(settings, extraction(), first)

    expect(readAccount(settings, 'mirage-cartography-llc')?.meetings.map((m) => m.file)).toEqual([first.file])
  })

  it('aborts a merge when existing graph metadata is unavailable, preserving its bytes', async () => {
    await mergeExtraction(settings, extraction(), first)
    const graphPath = join(brainDir(settings), 'graph.json')
    const original = readFileSync(graphPath)

    unavailable.statSuffix = '/graph.json'
    expect(() => readGraph(settings)).toThrow(/EIO/)
    await expect(mergeExtraction(settings, extraction(), second)).rejects.toThrow(/EIO/)
    unavailable.statSuffix = ''

    expect(readFileSync(graphPath)).toEqual(original)
  })

  it('does not cache a failed entity read as absence; a later hydration recovers without metadata change', async () => {
    await mergeExtraction(settings, extraction(), first)

    unavailable.readSuffix = accountSuffix
    expect(() => readAccount(settings, 'mirage-cartography-llc')).toThrow(/EIO/)
    expect(() => readAccount(settings, 'mirage-cartography-llc')).toThrow(/EIO/)
    unavailable.readSuffix = ''

    expect(readAccount(settings, 'mirage-cartography-llc')?.meetings.map((m) => m.file)).toEqual([first.file])
  })

  it('rechecks an existing target before merge write even after an earlier healthy read was cached', async () => {
    await mergeExtraction(settings, extraction(), first)
    const accountPath = join(brainDir(settings), 'entities', 'account', 'mirage-cartography-llc.json')
    const original = readFileSync(accountPath)
    expect(readAccount(settings, 'mirage-cartography-llc')).not.toBeNull() // prime the good-value cache

    unavailable.readSuffix = accountSuffix
    await expect(mergeExtraction(settings, extraction(), second)).rejects.toThrow(/EIO/)
    unavailable.readSuffix = ''

    expect(readFileSync(accountPath)).toEqual(original)
    expect(readAccount(settings, 'mirage-cartography-llc')?.meetings.map((m) => m.file)).toEqual([first.file])
  })

  it('refuses a direct replacement of an existing unreadable graph', async () => {
    await mergeExtraction(settings, extraction(), first)
    const graphPath = join(brainDir(settings), 'graph.json')
    const original = readFileSync(graphPath)
    const graph = readGraph(settings)

    unavailable.readSuffix = '/graph.json'
    await expect(writeGraph(settings, graph)).rejects.toThrow(/EIO/)
    unavailable.readSuffix = ''

    expect(readFileSync(graphPath)).toEqual(original)
  })

  it('does not quarantine or replace an index whose metadata is temporarily unavailable', async () => {
    const index = readIndex(settings)
    await writeIndex(settings, index)
    const indexPath = join(brainDir(settings), 'index.json')
    const original = readFileSync(indexPath)

    unavailable.statSuffix = '/index.json'
    expect(() => readIndex(settings)).toThrow(/EIO/)
    await expect(writeIndex(settings, index)).rejects.toThrow(/EIO/)
    unavailable.statSuffix = ''

    expect(readFileSync(indexPath)).toEqual(original)
    expect(readIndex(settings)).toEqual(index)
  })

  it('never merges over malformed existing graph JSON', async () => {
    await mergeExtraction(settings, extraction(), first)
    const graphPath = join(brainDir(settings), 'graph.json')
    const malformed = '{ synthetic partial JSON'
    writeFileSync(graphPath, malformed)

    await expect(mergeExtraction(settings, extraction(), second)).rejects.toThrow()

    expect(readFileSync(graphPath, 'utf8')).toBe(malformed)
  })

  it('refuses a direct graph replacement when existing JSON fails the graph schema', async () => {
    await mergeExtraction(settings, extraction(), first)
    const graphPath = join(brainDir(settings), 'graph.json')
    const previousGraph = readGraph(settings)
    const invalidGraph = '{"nodes":"not-an-array","edges":[]}'
    writeFileSync(graphPath, invalidGraph)

    await expect(writeGraph(settings, previousGraph)).rejects.toThrow()

    expect(readFileSync(graphPath, 'utf8')).toBe(invalidGraph)
  })
})
