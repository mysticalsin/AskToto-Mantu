import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { MeetingExtractionSchema } from '@shared/brain'
import { getSettings, setSettings } from '../store'
import { extractionSlug, ingestExtraction } from './ingest'
import { listEntities, readIndex, readMeetingExtraction } from './store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('electron')

const BODY = 'Claire: Our renewal is planned for Q3.\nClaire: My daughter has cancer.\nYou: I will send the deck.'
const fm = (fields: string) => `---\n${fields}\ndate: 2026-02-01\n---\n\n${BODY}`

const extraction = (callType?: Record<string, unknown>) =>
  MeetingExtractionSchema.parse({
    people: [{ name: 'Claire', role: 'CIO', org: 'Acme', confidence: 'EXTRACTED' }],
    account: { name: 'Acme', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    deal: { name: 'Acme Renewal', stage: 'renewal' },
    signals: [
      {
        kind: 'positive',
        statement: 'Renewal in Q3',
        quote: 'Our renewal is planned for Q3',
        confidence: 'EXTRACTED'
      },
      {
        kind: 'neutral',
        statement: 'Out for illness',
        quote: 'My daughter has cancer',
        confidence: 'EXTRACTED'
      }
    ],
    commitments: [{ text: 'Send the deck', by: 'you', quote: 'I will send the deck', confidence: 'EXTRACTED' }],
    ...(callType ? { call_type: callType } : {})
  })

describe('retention routing through the real ingest path', () => {
  let userData: string
  let meetingsFolder: string
  let restore: () => void = () => {}

  beforeEach(() => {
    restore = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-retention-userdata-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-retention-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    setSettings({ meetingsFolder, publishBrainPages: false })
  })

  afterEach(async () => {
    try {
      await settleBrainWritesForTests()
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } finally {
      restore()
    }
  })

  async function ingest(file: string, md: string, x = extraction()) {
    const path = join(meetingsFolder, file)
    writeFileSync(path, md, 'utf8')
    await ingestExtraction(getSettings(), x, md, path, md)
    await settleBrainWritesForTests()
    return path
  }

  it('sales: stored, filtered, merged into the sales entities', async () => {
    await ingest('sales.md', fm('mode: "sales"'))
    const stored = readMeetingExtraction(getSettings(), extractionSlug('sales.md'))
    expect(stored?.call_type).toMatchObject({ category: 'sales', source: 'mode' })
    expect(stored?.signals.map((s) => s.statement)).toEqual(['Renewal in Q3'])
    expect(listEntities(getSettings(), 'account')).toContain('acme')
  })

  it('unknown (generic mode, no model verdict) stores nothing and flags the meeting', async () => {
    await ingest('mystery.md', fm('mode: "meeting"'))
    expect(readMeetingExtraction(getSettings(), extractionSlug('mystery.md'))).toBeNull()
    expect(listEntities(getSettings(), 'account')).toEqual([])
    expect(listEntities(getSettings(), 'person')).toEqual([])
    expect(readIndex(getSettings()).ingested['mystery.md']).toMatchObject({
      ok: true,
      skipped: 'unclassified',
      needsClassification: true
    })
  })

  it('personal (explicit label) stores nothing and does not ask for a call type', async () => {
    await ingest('lunch.md', fm('mode: "meeting"\ncall_type: "personal"'))
    expect(readMeetingExtraction(getSettings(), extractionSlug('lunch.md'))).toBeNull()
    expect(listEntities(getSettings(), 'account')).toEqual([])
    const row = readIndex(getSettings()).ingested['lunch.md']
    expect(row).toMatchObject({ ok: true, skipped: 'personal', callType: { category: 'personal', source: 'user' } })
    expect(row?.needsClassification).toBeUndefined()
  })

  it('recruiting is stored in its own context and never touches the sales entities', async () => {
    await ingest('interview.md', fm('mode: "interview"'))
    const stored = readMeetingExtraction(getSettings(), extractionSlug('interview.md'))
    expect(stored?.call_type).toMatchObject({ category: 'recruiting', source: 'mode' })
    expect(stored?.retain_until).toBe('2027-02-01')
    expect(stored?.account).toBeNull()
    expect(listEntities(getSettings(), 'account')).toEqual([])
    expect(listEntities(getSettings(), 'person')).toEqual([])
    expect(listEntities(getSettings(), 'deal')).toEqual([])
  })

  it('internal keeps only the user-owned commitments and creates no person profiles', async () => {
    await ingest('standup.md', fm('mode: "meeting"\ncall_type: "internal/team_sync"'))
    const stored = readMeetingExtraction(getSettings(), extractionSlug('standup.md'))
    expect(stored?.call_type).toMatchObject({ category: 'internal', source: 'user' })
    expect(stored?.people).toEqual([])
    expect(stored?.signals).toEqual([])
    expect(stored?.commitments.map((c) => c.text)).toEqual(['Send the deck'])
    expect(listEntities(getSettings(), 'account')).toEqual([])
    expect(listEntities(getSettings(), 'deal')).toEqual([])
    expect(listEntities(getSettings(), 'person')).not.toContain('claire')
  })

  it('a confidential gate marker records the skip and stores nothing', async () => {
    const { policySkipMarker } = await import('./retention-stage')
    const md = fm('mode: "sales"\nconfidential: true')
    const path = join(meetingsFolder, 'secret.md')
    writeFileSync(path, md, 'utf8')
    await ingestExtraction(getSettings(), policySkipMarker('confidential'), md, path)
    await settleBrainWritesForTests()
    expect(readMeetingExtraction(getSettings(), extractionSlug('secret.md'))).toBeNull()
    expect(readIndex(getSettings()).ingested['secret.md']).toMatchObject({ ok: true, skipped: 'confidential' })
    expect(listEntities(getSettings(), 'account')).toEqual([])
  })
})
