import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { MeetingExtractionSchema } from '@shared/brain'
import { getSettings, setSettings } from '../store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { ingestExtraction } from './ingest'
import { wikiDir } from './publish'
import { listEntities, readAccount, readDeal, readPerson } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')

const meeting = (account: string) =>
  MeetingExtractionSchema.parse({
    title24: account,
    account: { name: account, sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' }
  })

describe('one company, one account', () => {
  let userData = ''
  let meetingsFolder = ''

  const accounts = () => listEntities(getSettings(), 'account').filter((id) => readAccount(getSettings(), id))
  const save = (account: string, file: string) =>
    ingestExtraction(getSettings(), meeting(account), '---\ndate: 2026-02-01\n---\n', join(meetingsFolder, file))

  beforeEach(() => {
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'metis-company-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'metis-company-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    setSettings({ meetingsFolder, publishBrainPages: true })
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  interface Suggestions {
    listSuggestions: (s: unknown) => Array<{ a: { id: string }; b: { id: string } }>
    keepApart: (s: unknown, a: string, b: string) => Promise<{ ok: boolean }>
    mergeSuggested: (s: unknown, a: string, b: string) => Promise<{ ok: boolean; seq?: number }>
    undoMerge: (s: unknown, seq: number) => Promise<{ ok: boolean; error?: string }>
  }
  const suggestions = async (): Promise<Suggestions> => {
    const path = './company-suggestions'
    return (await import(path)) as Suggestions
  }
  const page = (id: string) => existsSync(join(wikiDir(getSettings()), 'accounts', `${id}.md`))

  it('puts another spelling of the same legal form on the same account', async () => {
    await save('Northwind Inc', 'a.md')
    await save('Northwind, Incorporated', 'b.md')
    expect(accounts()).toEqual(['northwind-inc'])
    expect(
      readAccount(getSettings(), 'northwind-inc')
        ?.meetings.map((m) => m.file)
        .sort()
    ).toEqual(['a.md', 'b.md'])
  })

  it('keeps other scripts and other legal forms apart', async () => {
    for (const [i, name] of ['Acme 中国', 'Acme 日本', 'Acme', 'Acme SA', 'Acme GmbH'].entries())
      await save(name, `${i}.md`)
    expect(accounts()).toHaveLength(5)
    expect(accounts().map((id) => readAccount(getSettings(), id)!.meetings.length)).toEqual([1, 1, 1, 1, 1])
  })

  it('only suggests a missing legal form, merges on request with fresh pages, and can undo', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    expect(accounts().sort()).toEqual(['northwind', 'northwind-inc'])
    const mod = await suggestions()
    const [pair] = mod.listSuggestions(getSettings())
    const merged = await mod.mergeSuggested(getSettings(), pair!.a.id, pair!.b.id)
    expect(merged.ok).toBe(true)
    expect(accounts()).toHaveLength(1)
    expect([page('northwind'), page('northwind-inc')].filter(Boolean)).toHaveLength(1)
    expect((await mod.undoMerge(getSettings(), merged.seq!)).ok).toBe(true)
    expect(accounts()).toHaveLength(2)
    expect([page('northwind'), page('northwind-inc')]).toEqual([true, true])
  })

  const namedMeeting = MeetingExtractionSchema.parse({
    title24: 'Kickoff',
    account: { name: 'Northwind', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    people: [{ name: 'Robin Vale', role: null, org: 'Northwind', confidence: 'EXTRACTED' }],
    deal: { name: 'Renewal', stage: 'proposal', velocity: { signal: 'no-hard-date-found', evidence: '' } }
  })
  const mergePair = async () => {
    await ingestExtraction(getSettings(), namedMeeting, '---\ndate: 2026-02-01\n---\n', join(meetingsFolder, 'a.md'))
    await save('Northwind Inc', 'b.md')
    const mod = await suggestions()
    const merged = await mod.mergeSuggested(getSettings(), 'northwind', 'northwind-inc')
    expect(merged.ok).toBe(true)
    return { mod, seq: merged.seq! }
  }

  it('gives back the company name on every deal and person the merge renamed', async () => {
    const { mod, seq } = await mergePair()
    expect(readDeal(getSettings(), 'renewal')?.account).toBe('Northwind Inc')
    expect((await mod.undoMerge(getSettings(), seq)).ok).toBe(true)
    expect(readDeal(getSettings(), 'renewal')?.account).toBe('Northwind')
    expect(readPerson(getSettings(), 'robin-vale')?.account).toBe('Northwind')
  })

  it('refuses to undo once a meeting was read into the merged company', async () => {
    const { mod, seq } = await mergePair()
    await save('Northwind Inc', 'c.md')
    const undone = await mod.undoMerge(getSettings(), seq)
    expect(undone).toMatchObject({ ok: false, error: expect.stringContaining('changed after it') })
    expect(accounts()).toEqual(['northwind-inc'])
    expect(readAccount(getSettings(), 'northwind-inc')?.meetings).toHaveLength(3)
  })

  it('remembers Keep apart', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    const mod = await suggestions()
    expect((await mod.keepApart(getSettings(), 'northwind', 'northwind-inc')).ok).toBe(true)
    expect(mod.listSuggestions(getSettings())).toEqual([])
    expect((await mod.mergeSuggested(getSettings(), 'northwind', 'northwind-inc')).ok).toBe(false)
  })
})
