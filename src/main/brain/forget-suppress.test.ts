import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    hash: (...args: Parameters<typeof real.hash>) => {
      hashed.times += 1
      return real.hash(...args)
    }
  }
})
vi.mock('./in-steps', async (importOriginal) => {
  const real = await importOriginal<typeof import('./in-steps')>()
  return { ...real, inSteps: vi.fn(real.inSteps) }
})
vi.mock('electron')

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { brainDir, FORGOTTEN_FILE } from './brain-root'
import { formHash } from './forget-scrub'
import { addSuppressedForms, isSuppressed, suppressForgotten } from './forget-suppress'
import { inSteps } from './in-steps'
import { publishEntity, publishIndexes, wikiDir } from './publish'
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
  const ALIAS = 'Jay Dee'
  const guest = (id: string, ...texts: string[]): Promise<void> =>
    writePerson(
      s,
      id,
      PersonEntitySchema.parse({
        id,
        name: `Guest ${id}`,
        meetings: [{ file: `${id}.md`, date: '2026-06-01', title: `Call with ${NAME}` }],
        commitments: texts.map((text) => ({ text, by: `Guest ${id}`, meeting: `${id}.md` }))
      })
    )
  const page = (id: string): string => join(wikiDir(s), 'people', `${id}.md`)
  const publish = async (...ids: string[]): Promise<void> => {
    for (const id of ids) await publishEntity(s, 'person', id, new Set())
    await publishIndexes(s, new Set())
  }

  it.each([
    'is still there',
    'is gone another way',
    'cannot be read',
    'arrives after the first pages'
  ])('say nothing of the person while their own record %s', async (state) => {
    const record = join(brainDir(s), 'entities', 'person', `${ID}.json`)
    await writePerson(s, ID, PersonEntitySchema.parse({ id: ID, name: NAME, aliases: [ALIAS] }))
    await guest('one', `Call ${NAME} back`, `Ask ${ALIAS} for the plan`, 'Send the minutes')
    const bytes = readFileSync(record)
    if (state === 'cannot be read') writeFileSync(record, '{"id"')
    else if (state !== 'is still there') rmSync(record)
    await addSuppressedForms(s, [NAME, ALIAS, ID], [ID])
    await publish(ID, 'one')
    if (state === 'arrives after the first pages') {
      writeFileSync(record, bytes)
      await publish(ID, 'one')
    }

    const index = readFileSync(join(wikiDir(s), 'index.md'), 'utf8')
    expect(existsSync(page(ID))).toBe(false)
    expect(readFileSync(page('one'), 'utf8')).toContain('Send the minutes')
    expect(index).toContain('Guest one')
    expect(index).toContain('[one.md]')
    for (const text of [readFileSync(page('one'), 'utf8'), index]) expect(text).not.toMatch(/dupont|jay/i)
  })

  it('give the app a turn after each text of a long record, then show it as it is by then', async () => {
    await guest('one', ...Array.from({ length: 40 }, (_, i) => `Send plan ${i}`))
    await addSuppressedForms(s, [NAME, ID], [ID])
    vi.mocked(inSteps).mockImplementationOnce(async (look) => {
      let turns = 0
      while (!look.next().done) turns += 1
      expect(turns).toBeGreaterThan(40)
      await guest('one', 'Send the minutes', `Call ${NAME} back`)
    })

    await publish('one')

    const text = readFileSync(page('one'), 'utf8')
    expect(text).toContain('Send the minutes')
    expect(text).not.toMatch(/Send plan|dupont/i)
  })

  it('cost the index no look through what it does not show', async () => {
    for (let i = 0; i < 20; i++)
      await guest(`g${i}`, ...Array.from({ length: 10 }, () => 'Send the revised plan with the new estimate'))
    await addSuppressedForms(s, [NAME, ID], [ID])
    hashed.times = 0

    await publishIndexes(s, new Set())

    expect(hashed.times).toBeLessThan(500) // the 200 promises alone would take thousands
  })
})
