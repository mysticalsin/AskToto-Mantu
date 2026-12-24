import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema, PersonEntitySchema, type MeetingExtraction } from '@shared/brain'
import type { Settings } from '@shared/ipc'

const hashed = vi.hoisted(() => ({ times: 0 }))
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>()
  return {
    ...real,
    createHash: (...args: Parameters<typeof real.createHash>) => {
      hashed.times += 1
      return real.createHash(...args)
    }
  }
})
vi.mock('electron')

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { brainDir, FORGOTTEN_FILE } from './brain-root'
import { formHash } from './forget-scrub'
import { addSuppressedForms, isSuppressed, suppressForgotten, unfinishedErasures } from './forget-suppress'
import { publishIndexes } from './publish'
import { writePerson } from './store'

const NAME = 'Jean-Pierre Dupont'
const ID = 'jean-pierre-dupont'

let folder: string
let s: Settings

beforeEach(() => {
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'synthetic-suppress-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: true } as Settings
})
afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

/** What the next reading of a call with these people finds. */
const reading = (...names: string[]): MeetingExtraction =>
  MeetingExtractionSchema.parse({ people: names.map((name) => ({ name, role: null, org: 'Northwind' })) })
const peopleOf = (x: MeetingExtraction): string[] => suppressForgotten(s, x).extraction.people.map((p) => p.name)

describe('a forgotten person', () => {
  it.each([
    [NAME, NAME],
    [NAME, 'Jean Pierre Dupont'],
    ["Sean O'Brien", 'Sean O\u2019Brien'],
    ['Maria Eduarda dos Santos Silva', 'Maria Eduarda dos Santos Silva']
  ])('%s does not come back as %s', async (name, spelled) => {
    await addSuppressedForms(s, [name])
    expect(peopleOf(reading('Dana Roe', spelled))).toEqual(['Dana Roe'])
    expect(isSuppressed(s, spelled)).toBe(true)
  })

  it('does not come back when an older version made the list', () => {
    mkdirSync(brainDir(s), { recursive: true })
    const list = { v: 1, salt: 'aa', hashes: [formHash('aa', NAME)] }
    writeFileSync(join(brainDir(s), FORGOTTEN_FILE), JSON.stringify(list))
    expect(peopleOf(reading('Dana Roe', NAME))).toEqual(['Dana Roe'])
    expect(isSuppressed(s, NAME)).toBe(true)
  })
})

describe('pages while an erasure is unfinished', () => {
  const person = (id: string, name: string, text = ''): Promise<void> =>
    writePerson(
      s,
      id,
      PersonEntitySchema.parse({
        id,
        name,
        commitments: Array.from({ length: 10 }, (_, i) => ({ text: `${text} ${i}`, by: name, meeting: 'a.md' }))
      })
    )
  /** How many hashes it takes to write the index pages. */
  const cost = async (): Promise<number> => {
    hashed.times = 0
    await publishIndexes(s, new Set())
    return hashed.times
  }

  it('are looked through for the names in the record that is still there, not word by word', async () => {
    const people = 20
    await person(ID, NAME)
    for (let i = 0; i < people; i++)
      await person(`guest-${i}`, `Guest ${i}`, 'sends the revised plan with the new estimate')
    const before = await cost()

    await addSuppressedForms(s, [NAME, ID], [ID])

    expect(await cost()).toBeLessThanOrEqual(before + 2 * people)
    const erasures = unfinishedErasures(s)
    expect(erasures?.isErased(ID)).toBe(true)
    expect(erasures?.isErased('guest-1')).toBe(false)
    expect(erasures?.mentions('Call Jean Pierre Dupont back')).toBe(true)
  })

  it('leave nothing out once the record is gone another way', async () => {
    await person('guest-1', 'Guest 1')
    await addSuppressedForms(s, [NAME, ID], [ID])
    expect(unfinishedErasures(s)).toBeNull()
  })
})
