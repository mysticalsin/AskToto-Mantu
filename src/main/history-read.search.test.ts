import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, realpath, lstat, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
let decoded: string[] = []
let onDecode: (() => void) | undefined
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))
vi.mock('./transcripts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./transcripts')>()
  return {
    ...original,
    decodeSavedMeetingAsync: (...args: Parameters<typeof original.decodeSavedMeetingAsync>) => {
      decoded.push(args[2] ?? '')
      onDecode?.()
      return original.decodeSavedMeetingAsync(...args)
    }
  }
})

import { countTerm, countWords } from './history-search-text'
import { useStorageForTests } from './infra/storage/meetings-storage'
import { clearHistoryReadCache, listMeetings, parseSearchTerms, searchMeetings } from './history-read'
import { removeMeetingFile } from './meeting-files'

const FILE = '2026-01-05_100000-acme.md'

function meeting(title: string, body: string, extra: string[] = []): string {
  return [
    '---',
    'type: meeting-transcript',
    `title: "${title}"`,
    'date: "2026-01-05T10:00:00.000Z"',
    ...extra,
    '---',
    '',
    '## Full transcript',
    '',
    body,
    ''
  ].join('\n')
}

let folder: string
const save = (file: string, text: string): void => writeFileSync(join(folder, file), text)

beforeEach(() => {
  useStorageForTests()
  clearHistoryReadCache()
  decoded = []
  onDecode = undefined
  folder = mkdtempSync(join(tmpdir(), 'metis-search-'))
  testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
})

afterEach(() => {
  clearHistoryReadCache()
  rmSync(folder, { recursive: true, force: true })
})

describe('what History keeps of a body', () => {
  // A group of one long word left as it was cut from the body would keep the whole decrypted body in memory.
  it('copies every word group, a group of one included', () => {
    const words = countWords('internationalisation budget budget')
    expect(words.map(([, joined]) => joined)).toEqual(['internationalisation\n', 'budget\n'])
    expect(countTerm(words, 'budget')).toBe(2)
  })
})

describe('History search and accented words', () => {
  it('folds terms the same way for both spellings of an accent', () => {
    expect(parseSearchTerms('Réunion VALIDÉ')).toEqual(['reunion', 'valide'])
    expect(parseSearchTerms('Réunion'.normalize('NFD'))).toEqual(['reunion'])
    expect(parseSearchTerms('é'.normalize('NFD'))).toEqual([])
  })

  it('finds accented titles and text from plain or decomposed typing', async () => {
    save(FILE, meeting('Réunion Acme', 'Le budget est validé à Montréal.'))
    for (const query of ['reunion', 'valide', 'montreal', 'Montréal'.normalize('NFD')]) {
      expect((await searchMeetings(query)).total, query).toBe(1)
    }
  })

  it('finds decomposed text from composed typing', async () => {
    save(FILE, meeting('Acme', 'Le budget est validé.'.normalize('NFD')))
    expect((await searchMeetings('validé')).total).toBe(1)
  })

  it('finds a participant by name without the accent', async () => {
    save(FILE, meeting('Acme', 'Budget.', ['participants: [You, Zoé]']))
    expect((await searchMeetings('zoe')).total).toBe(1)
  })

  it('centres the snippet on the match after many decomposed characters', async () => {
    const before = 'é '.repeat(300).normalize('NFD')
    save(FILE, meeting('Acme', `${before}le jalon validé ensuite`))
    const [hit] = (await searchMeetings('valide')).hits
    expect(hit?.snippet.normalize('NFC')).toContain('le jalon validé ensuite')
  })
})

describe('History read cache', () => {
  it('does not decrypt an unchanged library again once it is larger than the text budget', async () => {
    const filler = 'budget pilot '.repeat(80_000)
    for (let i = 0; i < 40; i++) save(`2026-01-05_1000${String(i).padStart(2, '0')}-acme.md`, meeting('Acme', filler))
    await listMeetings()
    decoded = []
    expect((await listMeetings()).length).toBe(40)
    expect(decoded).toEqual([])
  })

  it('keeps nothing from a read that was running when the owner changed', async () => {
    save(FILE, meeting('Acme', 'Budget.'))
    onDecode = () => clearHistoryReadCache()
    await listMeetings()
    onDecode = undefined
    decoded = []
    await listMeetings()
    expect(decoded).toHaveLength(1)
  })

  it('does not keep the text of a confidential meeting', async () => {
    save(FILE, meeting('Acme', 'Budget.', ['confidential: true']))
    expect((await searchMeetings('budget')).total).toBe(1)
    decoded = []
    expect((await searchMeetings('budget')).total).toBe(1)
    expect(decoded).toHaveLength(1)
  })

  it('forgets a deleted meeting even if a file with the same version appears', async () => {
    const version = { mtimeMs: 1, ctimeMs: 1 }
    useStorageForTests({
      fs: {
        readdir: (path) => readdir(path),
        readFile: (path) => readFile(path),
        realpath: (path) => realpath(path),
        stat: async (path) => {
          const stats = await stat(path)
          return { ...version, size: stats.size, isFile: () => stats.isFile() }
        },
        lstat: async (path) => ({ isSymbolicLink: (await lstat(path)).isSymbolicLink() })
      }
    })
    save(FILE, meeting('Acme', 'Budget.'))
    expect((await searchMeetings('budget')).total).toBe(1)
    await removeMeetingFile(folder, FILE)
    save(FILE, meeting('Acme', 'Pilots.'))
    expect((await searchMeetings('budget')).total).toBe(0)
  })
})
