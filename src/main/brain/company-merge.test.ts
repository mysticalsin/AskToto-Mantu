import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { MeetingExtractionSchema } from '@shared/brain'
import { getSettings, setSettings } from '../store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { readCorrectionsJournal } from './corrections'
import { ingestExtraction } from './ingest'
import { wikiDir } from './publish'
import { publishRecords } from './publish-correction'
import { retractMeeting } from './retract-meeting'
import { listEntities, purgeBrain, readAccount, readDeal, readGraph, readPerson } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')
/** While a test holds this, the pages after a merge wait for it. */
const pages = vi.hoisted(() => ({ held: undefined as Promise<void> | undefined }))
vi.mock('./publish-correction', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./publish-correction')>()
  const publishRenamed: typeof actual.publishRenamed = (...args) =>
    pages.held ? pages.held.then(() => actual.publishRenamed(...args)) : actual.publishRenamed(...args)
  return { ...actual, publishRenamed }
})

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

  /** The pages follow the answer through one queue: this waits for what is in it. */
  const published = () => publishRecords(getSettings(), [])

  afterEach(async () => {
    await published()
    await settleBrainWritesForTests()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  interface Suggestions {
    listSuggestions: (s: unknown) => Promise<Array<{ a: { id: string }; b: { id: string } }>>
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
    const [pair] = await mod.listSuggestions(getSettings())
    const merged = await mod.mergeSuggested(getSettings(), pair!.a.id, pair!.b.id)
    expect(merged.ok).toBe(true)
    expect(accounts()).toHaveLength(1)
    await published()
    expect([page('northwind'), page('northwind-inc')].filter(Boolean)).toHaveLength(1)
    expect((await mod.undoMerge(getSettings(), merged.seq!)).ok).toBe(true)
    expect(accounts()).toHaveLength(2)
    await published()
    expect([page('northwind'), page('northwind-inc')]).toEqual([true, true])
  })

  it('answers a merge and its undo before their pages are written', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    const mod = await suggestions()
    const count = () => [page('northwind'), page('northwind-inc')].filter(Boolean).length
    /** The answer, and the pages there were when it came; the pages follow once they may be written. */
    const whilePagesWait = async <T>(act: () => Promise<T>): Promise<[T, number]> => {
      let release!: () => void
      const held = new Promise<void>((done) => (release = done))
      pages.held = held
      const answer = await act()
      const then = count()
      pages.held = undefined
      release()
      await held
      await published()
      return [answer, then]
    }
    const [merged, both] = await whilePagesWait(() => mod.mergeSuggested(getSettings(), 'northwind', 'northwind-inc'))
    expect([merged.ok, both, count()]).toEqual([true, 2, 1])
    const [undone, one] = await whilePagesWait(() => mod.undoMerge(getSettings(), merged.seq!))
    expect([undone.ok, one, count()]).toEqual([true, 1, 2])
  })

  it('reports a merge as done even when its pages cannot be written', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    const mod = await suggestions()
    // A file where the pages folder belongs: every page write fails.
    const pages = wikiDir(getSettings())
    rmSync(pages, { recursive: true, force: true })
    writeFileSync(pages, 'not a folder')
    const merged = await mod.mergeSuggested(getSettings(), 'northwind', 'northwind-inc')
    expect(merged).toMatchObject({ ok: true, seq: expect.any(Number) })
    expect(accounts()).toHaveLength(1)
  })

  const namedMeeting = MeetingExtractionSchema.parse({
    title24: 'Kickoff',
    account: { name: 'Northwind', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    people: [{ name: 'Robin Vale', role: null, org: 'Northwind', confidence: 'EXTRACTED' }],
    deal: { name: 'Renewal', stage: 'proposal', velocity: { signal: 'no-hard-date-found', evidence: '' } }
  })
  const mergePair = async (alsoNorthwind?: string) => {
    await ingestExtraction(getSettings(), namedMeeting, '---\ndate: 2026-02-01\n---\n', join(meetingsFolder, 'a.md'))
    if (alsoNorthwind) await save('Northwind', alsoNorthwind)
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

  it('gives back the graph node and edges the merge moved onto the other company', async () => {
    await ingestExtraction(getSettings(), namedMeeting, '---\ndate: 2026-02-01\n---\n', join(meetingsFolder, 'a.md'))
    await save('Northwind Inc', 'b.md')
    const graph = () => {
      const g = readGraph(getSettings())
      return {
        nodes: g.nodes.map((n) => `${n.id}|${n.label}`).sort(),
        edges: g.edges.map((e) => `${e.from}|${e.to}|${e.rel}|${e.confidence}`).sort()
      }
    }
    const before = graph()
    const mod = await suggestions()
    const merged = await mod.mergeSuggested(getSettings(), 'northwind', 'northwind-inc')
    expect(graph()).not.toEqual(before)
    expect((await mod.undoMerge(getSettings(), merged.seq!)).ok).toBe(true)
    expect(graph()).toEqual(before)
  })

  it('keeps no saved graph edge to a meeting that was deleted after the merge', async () => {
    // c.md keeps the merged-away company alive, so the merge stays in the journal after a.md goes.
    const { seq } = await mergePair('c.md')
    await retractMeeting(getSettings(), 'a.md')
    const saved = JSON.stringify(readCorrectionsJournal(getSettings()).find((e) => e.seq === seq))
    expect(saved).toContain('meeting:c-md')
    expect(saved).not.toContain('meeting:a-md')
    expect(saved).not.toContain('person:robin-vale')
  })

  it('still remembers Keep apart after a rebuild of the brain', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    const mod = await suggestions()
    expect((await mod.keepApart(getSettings(), 'northwind', 'northwind-inc')).ok).toBe(true)
    expect(purgeBrain(getSettings(), { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    expect(await mod.listSuggestions(getSettings())).toEqual([])
  })

  it('remembers Keep apart', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    const mod = await suggestions()
    expect((await mod.keepApart(getSettings(), 'northwind', 'northwind-inc')).ok).toBe(true)
    expect(await mod.listSuggestions(getSettings())).toEqual([])
    expect((await mod.mergeSuggested(getSettings(), 'northwind', 'northwind-inc')).ok).toBe(false)
  })
})
