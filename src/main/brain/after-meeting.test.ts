import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { BrainIndexSchema, PersonEntitySchema } from '@shared/brain'
import type { ContentPresence } from '../infra/storage/dataless'
import type { StorageFs } from '../infra/storage/gateway'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { lintWarningsChange } from './lint'
import { brainDir, purgeBrain, writePerson } from './store'

let folder: string
let s: Settings

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'asktoto-after-meeting-'))
  s = { meetingsFolder: folder } as Settings
  useStorageForTests()
})
afterEach(async () => {
  await settleBrainWritesForTests()
  useStorageForTests()
  rmSync(folder, { recursive: true, force: true })
})

const person = (id: string, role: string) => PersonEntitySchema.parse({ id, name: 'Sam Sample', role })
const indexWith = (warnings: string[]) => BrainIndexSchema.parse({ warnings })

/** The real disk, except that one file's content does not answer. */
const silentFor = (name: string): StorageFs => ({
  readdir: (path) => readdir(path),
  readFile: async (path) => {
    if (path.endsWith(name)) throw Object.assign(new Error('no answer'), { code: 'EIO' })
    return readFile(path)
  },
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
  lstat: async (path) => {
    const stats = await lstat(path)
    return { isSymbolicLink: stats.isSymbolicLink(), stats }
  }
})

/** A person tied to two companies, which the lint warns about. */
const twoCompanies = PersonEntitySchema.parse({
  id: 'sam-sample',
  name: 'Sam Sample',
  org_provenance: {
    value: 'Northwind',
    confidence: 'EXTRACTED',
    source_file: 'b.md',
    date: '2026-02-02',
    superseded: [{ value: 'Contoso', confidence: 'EXTRACTED', source_file: 'a.md', date: '2026-02-01' }]
  }
})

const lintedOver = async (idx: ReturnType<typeof indexWith>) => {
  ;(await lintWarningsChange(s))(idx)
  return idx.warnings
}

describe('lint warnings after a meeting', () => {
  it('replaces the list only when every record answered', async () => {
    await writePerson(s, 'sam-sample', person('sam-sample', 'lead'))
    const answered = indexWith(['kept'])
    ;(await lintWarningsChange(s))(answered)
    expect(answered.warnings).toEqual([])

    useStorageForTests({ fs: silentFor('sam-sample.json') })
    await writePerson(s, 'sam-sample', person('sam-sample', 'head')) // a new version, so no cached copy answers
    expect(await lintedOver(indexWith(['kept']))).toEqual(['kept'])
  })

  it('downloads a record that is only in the cloud and counts its warnings', async () => {
    await writePerson(s, 'sam-sample', twoCompanies)
    useStorageForTests({
      detector: {
        classify: async (files) => new Map(files.map((f): [string, ContentPresence] => [f.path, 'dataless']))
      }
    })
    expect(await lintedOver(indexWith(['kept']))).toEqual([expect.stringContaining('multiple accounts')])
  })

  it('leaves out a damaged record and still saves the new list', async () => {
    await writePerson(s, 'sam-sample', twoCompanies)
    writeFileSync(join(brainDir(s), 'entities', 'person', 'broken.json'), '{ not json', 'utf8')
    expect(await lintedOver(indexWith(['kept']))).toEqual([expect.stringContaining('multiple accounts')])
  })

  it('writes nothing into a store that was erased meanwhile', async () => {
    await writePerson(s, 'sam-sample', person('sam-sample', 'lead'))
    const change = await lintWarningsChange(s)
    purgeBrain(s, { mode: 'erase' })
    const idx = indexWith(['kept'])
    change(idx)
    expect(idx.warnings).toEqual(['kept'])
  })
})

describe('the first entity writes of a store with old-version files', () => {
  it('copies the old files first and lands two writes to one file in their order', async () => {
    const dir = join(brainDir(s), 'entities', 'person')
    mkdirSync(dir, { recursive: true })
    const old = JSON.stringify({ name: 'Old Record', meetings: [] })
    writeFileSync(join(dir, 'old-record.json'), old, 'utf8')

    const first = writePerson(s, 'sam-sample', person('sam-sample', 'first'))
    const second = writePerson(s, 'sam-sample', person('sam-sample', 'second'))
    await Promise.all([first, second])

    const copy = join(`${brainDir(s)}.backup-v1`, 'entities', 'person')
    expect(readFileSync(join(copy, 'old-record.json'), 'utf8')).toBe(old)
    expect(existsSync(join(copy, 'sam-sample.json'))).toBe(false)
    expect(JSON.parse(readFileSync(join(dir, 'sam-sample.json'), 'utf8')).role).toBe('second')
  })
})
