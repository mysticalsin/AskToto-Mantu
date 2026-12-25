import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { DealEntitySchema, MeetingExtractionSchema, PersonEntitySchema } from '@shared/brain'

vi.mock('electron')
/** A record whose direct reads fail, and how often. */
const silent = vi.hoisted(() => ({ path: '', times: 0 }))
vi.mock('../transcripts', async (orig) => {
  const real = await orig<typeof import('../transcripts')>()
  return {
    ...real,
    readSavedFile: (path: string): string => {
      if (path === silent.path && silent.times-- > 0) throw Object.assign(new Error('no answer'), { code: 'EIO' })
      return real.readSavedFile(path)
    }
  }
})

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { loadAliasMap } from './alias-map-load'
import { forgetPerson } from './forget-person'
import { retractMeeting } from './retract-meeting'
import { brainDir, readDeal, readPerson, slugify, writeDeal, writeMeetingExtraction, writePerson } from './store'
import { anyUnseen } from './unseen-files'

const [A, B] = ['a.md', 'b.md']
let folder: string
let s: Settings
const pilotFile = (): string => join(brainDir(s), 'entities', 'deal', 'pilot.json')
const deal = {
  id: 'pilot',
  name: 'Pilot',
  account: 'Acme',
  meetings: [
    { file: A, date: '2026-02-01', title: 'First' },
    { file: B, date: '2026-02-02', title: 'Second' }
  ],
  commitments: [
    { text: 'Send the plan', by: 'Quentin Vale', meeting: A, date: '2026-02-01' },
    { text: 'Book the room', by: 'Dana Roe', meeting: B, date: '2026-02-02' }
  ]
}

beforeEach(() => {
  silent.path = ''
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'asktoto-unseen-files-test-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: false } as Settings
})
afterEach(async () => {
  await settleBrainWritesForTests()
  useStorageForTests()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('anyUnseen', () => {
  const answers = { gone: null, damaged: '{"id":', 'merged away': { id: 'pilot', merged_into: 'other' }, whole: deal }

  it.each([
    ['gone', undefined, false],
    ['damaged', undefined, false],
    ['merged away', undefined, false],
    ['whole', 'EACCES', false],
    ['whole', 'EIO', true],
    ['whole', undefined, true] // it answers only now
  ] as const)('a record that is %s, read error %s: %s', async (state, code, unseen) => {
    const content = answers[state]
    if (content) {
      mkdirSync(dirname(pilotFile()), { recursive: true })
      writeFileSync(pilotFile(), typeof content === 'string' ? content : JSON.stringify(content))
    }
    const read = async (path: string): Promise<Buffer> => {
      if (code && path.endsWith('pilot.json')) throw Object.assign(new Error('refused'), { code })
      return readFile(path)
    }
    useStorageForTests({
      fs: {
        readdir: async (path) => readdir(path),
        readFile: read,
        readFileBounded: read,
        realpath: async (path) => realpath(path),
        stat: async (path) => stat(path),
        lstat: async (path) => {
          const stats = await lstat(path)
          return { isSymbolicLink: stats.isSymbolicLink(), stats }
        }
      }
    })
    expect(await anyUnseen(s, [['deal', 'pilot']])).toBe(unseen)
  })
})

describe('a removal while a record gives no answer, and its names are known from a moment ago', () => {
  beforeEach(async () => {
    for (const file of [A, B]) {
      writeFileSync(join(folder, file), '---\ntype: meeting-transcript\n---\n\n## Full transcript\n\nMe: hello\n')
      const people = [{ name: file === A ? 'Quentin Vale' : 'Dana Roe' }]
      const reading = { title24: 'Call', source_file: file, date: '2026-02-01', people, deal: { name: 'Pilot' } }
      await writeMeetingExtraction(s, slugify(file), MeetingExtractionSchema.parse(reading))
    }
    const meetings = [deal.meetings[0]]
    await writePerson(
      s,
      'quentin-vale',
      PersonEntitySchema.parse({ id: 'quentin-vale', name: 'Quentin Vale', meetings })
    )
    await writeDeal(s, 'pilot', DealEntitySchema.parse(deal))
    utimesSync(pilotFile(), new Date(0), new Date(0)) // read again, not remembered
    await loadAliasMap(s)
    silent.path = pilotFile()
  })

  it('keeps a whole record that failed to be read once, and takes the meeting out of it on the retry', async () => {
    silent.times = 1
    expect((await retractMeeting(s, A)).complete).toBe(false)
    expect(existsSync(pilotFile())).toBe(true)

    expect((await retractMeeting(s, A)).complete).toBe(true)
    expect(readDeal(s, 'pilot')?.meetings.map((m) => m.file)).toEqual([B])
  })

  it('does not call an erasure complete, so that the next one finds the person and finishes it', async () => {
    silent.times = 99
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ found: true, complete: false })
    expect(readFileSync(pilotFile(), 'utf8')).toContain('Quentin')

    silent.times = 0
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ found: true, complete: true })
    expect(readFileSync(pilotFile(), 'utf8')).not.toContain('Quentin')
    expect(readPerson(s, 'quentin-vale')).toBeNull()
  })
})
