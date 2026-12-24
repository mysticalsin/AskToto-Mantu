import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { BrainIndexSchema, PersonEntitySchema } from '@shared/brain'
import type { ContentPresence } from '../infra/storage/dataless'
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

describe('lint warnings after a meeting', () => {
  it('replaces the list only when every record answered', async () => {
    await writePerson(s, 'sam-sample', person('sam-sample', 'lead'))
    const answered = indexWith(['kept'])
    ;(await lintWarningsChange(s))(answered)
    expect(answered.warnings).toEqual([])

    useStorageForTests({
      detector: {
        classify: async (files) => new Map(files.map((f): [string, ContentPresence] => [f.path, 'dataless']))
      }
    })
    await writePerson(s, 'sam-sample', person('sam-sample', 'head')) // a new version, so no cached copy answers
    const unanswered = indexWith(['kept'])
    ;(await lintWarningsChange(s))(unanswered)
    expect(unanswered.warnings).toEqual(['kept'])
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
