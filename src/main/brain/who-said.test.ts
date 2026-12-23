import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, PersonEntitySchema } from '@shared/brain'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { isUsersEntry } from './who-said'

vi.mock('electron')

const { mergeExtraction } = await import('./ingest')
const { readPerson, readAccount, writePerson } = await import('./store')
const { publishAll } = await import('./publish')

const TRANSCRIPT = [
  '## Full transcript',
  '',
  '**[10:00:00] You:** We can deliver the pilot in March.',
  '',
  '**[10:00:05] Them (Priya Raman):** Our budget is fixed for this year.',
  '',
  '**[10:00:09] Them:** The security review worries us a lot.',
  '',
  '**[10:00:12] Them (Helene Martin):** EU hosting suits us well.'
].join('\n')

const signal = (statement: string, quote: string) => ({ kind: 'neutral', statement, quote })
const person = (name: string) => ({ name, org: 'Northwind', confidence: 'EXTRACTED' })

const extraction = () =>
  MeetingExtractionSchema.parse({
    title24: 'Pilot',
    account: { name: 'Northwind', sector: 'retail', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    people: [person('Alex'), person('Priya Raman'), person('Helene')],
    deal: null,
    signals: [
      signal('Pilot in March', 'We can deliver the pilot in March.'),
      signal('Budget is fixed', 'Our budget is fixed for this year.'),
      signal('Security worries', 'The security review worries us a lot.'),
      signal('EU hosting suits', 'EU hosting suits us well.'),
      signal('No quote', '')
    ],
    commitments: [{ text: 'Send the plan', by: 'Alex', quote: 'We can deliver the pilot in March.' }]
  })

describe('who said it', () => {
  let dir: string
  let s: Settings
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'who-said-'))
    s = { meetingsFolder: dir, encryptTranscripts: false, profile: { name: 'Alex' } } as unknown as Settings
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('gives a person only what a line with their name says, and never files the user as a contact', async () => {
    await mergeExtraction(s, extraction(), { file: 'm1.md', date: '2026-03-01', title: 'Pilot' }, undefined, TRANSCRIPT)
    expect(readPerson(s, 'priya-raman')!.stance_trail).toEqual([
      { meeting: 'm1.md', kind: 'neutral', statement: 'Budget is fixed', said: true }
    ])
    expect(readPerson(s, 'helene')!.stance_trail.map((t) => t.statement)).toEqual(['EU hosting suits'])
    expect(readPerson(s, 'alex')).toBeNull()
    expect(readAccount(s, 'northwind')!.people).toEqual(['Priya Raman', 'Helene'])
    expect(readPerson(s, 'you')!.commitments.map((c) => c.by)).toEqual(['you'])
  })

  it('keeps a namesake of the user who speaks on the other side', async () => {
    const x = extraction()
    await mergeExtraction(
      s,
      x,
      { file: 'm1.md', date: '2026-03-01', title: 'Pilot' },
      undefined,
      TRANSCRIPT.replace('Them (Priya Raman)', 'Them (Alex)')
    )
    const alex = readPerson(s, 'alex')!
    expect(alex.stance_trail.map((t) => t.statement)).toEqual(['Budget is fixed'])
    expect(isUsersEntry(alex, s)).toBe(false)
  })

  it('publishes no page for an entry stored for the user', async () => {
    await writePerson(s, 'alex', PersonEntitySchema.parse({ id: 'alex', name: 'Alex' }))
    await writePerson(s, 'dana', PersonEntitySchema.parse({ id: 'dana', name: 'Dana' }))
    await publishAll({ ...s, publishBrainPages: true })
    expect(existsSync(join(dir, 'wiki', 'people', 'dana.md'))).toBe(true)
    expect(existsSync(join(dir, 'wiki', 'people', 'alex.md'))).toBe(false)
    expect(readFileSync(join(dir, 'wiki', 'index.md'), 'utf8')).not.toContain('people/alex.md')
  })

  it('knows a contact an earlier version filed for the user', () => {
    const stored = (name: string) => PersonEntitySchema.parse({ name })
    const full = { profile: { name: 'Alex Martin' } } as unknown as Settings
    expect(isUsersEntry(stored('Alex'), full)).toBe(true)
    expect(isUsersEntry(stored('Álex  MARTIN'), full)).toBe(true)
    expect(isUsersEntry(stored('Alex Dupont'), full)).toBe(false)
    expect(isUsersEntry(stored('Alex'), { profile: { name: '' } } as unknown as Settings)).toBe(false)
  })
})
