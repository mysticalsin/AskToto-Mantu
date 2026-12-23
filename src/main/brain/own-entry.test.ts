import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, PersonEntitySchema } from '@shared/brain'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { isUser, ownLedger, speakerLines } from './who-said'

vi.mock('electron')

const { mergeExtraction } = await import('./ingest')
const { readPerson, readAccount } = await import('./store')

let dir: string
let s: Settings

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'metis-own-entry-'))
  s = { meetingsFolder: dir, encryptTranscripts: false, profile: { name: 'Alex Martin' } } as unknown as Settings
})

afterEach(async () => {
  await settleBrainWritesForTests()
  rmSync(dir, { recursive: true, force: true })
})

describe('the user own stored entry', () => {
  const entry = PersonEntitySchema.parse({
    id: 'alex-martin',
    name: 'Alex Martin',
    account: 'Northwind',
    stance_trail: [{ meeting: 'a.md', kind: 'neutral', statement: 'Something', said: true }],
    commitments: [{ text: 'Send the plan', by: 'Alex Martin', meeting: 'a.md', date: '2026-11-10', status: 'open' }]
  })

  it('keeps its promises under no contact name, and nothing else', () => {
    const own = ownLedger(entry)!
    expect(own.commitments).toEqual(entry.commitments)
    expect(own).toMatchObject({ id: 'alex-martin', name: 'Your own name: Alex Martin', own: true, account: null })
    expect(own.stance_trail).toEqual([])
    expect(ownLedger({ ...entry, commitments: [] })).toBeNull()
  })

  it('is not mistaken for a named other side speaker who shares the first name', () => {
    const lines = speakerLines('**[10:00:00] Them (Alex Dupont):** We will send the figures.')
    expect(isUser('Alex', 'Alex Martin', lines)).toBe(false)
    expect(isUser('Alex Martin', 'Alex Martin', lines)).toBe(true)
  })
})

describe('the company of a person', () => {
  it('is not guessed from the company of the meeting', async () => {
    const x = MeetingExtractionSchema.parse({
      title24: 'Pilot',
      account: { name: 'Northwind', sector: 'retail', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
      people: [
        { name: 'Priya Raman', org: 'Northwind', confidence: 'EXTRACTED' },
        { name: 'Sam Lee', org: null, confidence: 'EXTRACTED' },
        { name: 'Noor Haddad', org: 'Contoso', confidence: 'EXTRACTED' }
      ],
      deal: null
    })
    await mergeExtraction(s, x, { file: 'a.md', date: '2026-11-10', title: 'Pilot' })
    expect(readAccount(s, 'northwind')!.people).toEqual(['Priya Raman'])
    expect(readPerson(s, 'sam-lee')!.account).toBeNull()
    expect(readPerson(s, 'noor-haddad')!.account).toBe('Contoso')
  })
})
