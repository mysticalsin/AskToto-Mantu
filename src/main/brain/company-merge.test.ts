import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { MeetingExtractionSchema } from '@shared/brain'
import { getSettings, setSettings } from '../store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { mergeDuplicateCompanies } from './brain-repairs'
import { ingestExtraction } from './ingest'
import { listEntities, readAccount, writeAccount } from './store'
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
    setSettings({ meetingsFolder })
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  it('puts a suffixed spelling on the existing account and shows the longest name', async () => {
    await save('Northwind', 'a.md')
    await save('Northwind Inc', 'b.md')
    expect(accounts()).toEqual(['northwind'])
    const account = readAccount(getSettings(), 'northwind')
    expect(account?.name).toBe('Northwind Inc')
    expect(account?.meetings.map((m) => m.file).sort()).toEqual(['a.md', 'b.md'])
  })

  it('merges two existing records without losing a meeting, and a second run changes nothing', async () => {
    await save('Northwind', 'a.md')
    const first = readAccount(getSettings(), 'northwind')!
    await writeAccount(getSettings(), 'northwind-ltd', {
      ...first,
      id: 'northwind-ltd',
      name: 'Northwind Ltd',
      meetings: [{ file: 'old.md', date: '2026-01-01', title: 'old' }]
    })
    expect((await mergeDuplicateCompanies(getSettings())).merged).toBe(1)
    expect(accounts()).toEqual(['northwind-ltd'])
    expect(
      readAccount(getSettings(), 'northwind-ltd')
        ?.meetings.map((m) => m.file)
        .sort()
    ).toEqual(['a.md', 'old.md'])
    expect((await mergeDuplicateCompanies(getSettings())).merged).toBe(0)
  })
})
