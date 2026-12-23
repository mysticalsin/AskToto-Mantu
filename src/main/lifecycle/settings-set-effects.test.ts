import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { dialog } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainRead } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { brainDir } from '../brain/brain-root'
import { runOkfDailyOrganize } from '../brain/okf-daily-organizer'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import {
  confirmEncryptWithPublishedWikiConsent,
  confirmPublishBrainPagesConsent,
  removePublishedCopies
} from './settings-set-effects'

vi.mock('electron', async () => ({
  ...(await import('../../../__mocks__/electron')),
  dialog: { showMessageBox: vi.fn() }
}))

/** The detail text the person is shown before answering. */
async function shownBy(confirm: typeof confirmPublishBrainPagesConsent): Promise<string> {
  const box = vi.spyOn(dialog, 'showMessageBox').mockResolvedValue({ response: 1, checkboxChecked: false })
  await confirm(null)
  const options = box.mock.calls[0]?.[0] as unknown as { detail: string }
  return options.detail
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('publish consent names everything that is published', () => {
  it.each([
    ['publish', confirmPublishBrainPagesConsent],
    ['encrypt', confirmEncryptWithPublishedWikiConsent]
  ] as const)('both plain-text folders and email addresses (%s)', async (_name, confirm) => {
    const detail = await shownBy(confirm)
    expect(detail).toContain('wiki/')
    expect(detail).toContain('Second-Brain')
    expect(detail).toContain('email addresses')
    expect(detail).toContain('confidential')
    expect(detail).toContain('removes the generated pages')
    expect(detail).toContain('notes')
    expect(detail).not.toContain('\u2014')
  })
})

describe('turning publishing off', () => {
  let folder: string
  let s: Settings
  let warned: number

  const put = (path: string, body: string): string => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
    return path
  }
  const generated = '---\nmanaged_by: metis-okf\n---\n# Zephyr\n'

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'publish-off-'))
    s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: false } as Settings
    warned = 0
    vi.spyOn(dialog, 'showMessageBox').mockImplementation(async () => {
      warned += 1
      return { response: 0, checkboxChecked: false }
    })
  })

  afterEach(() => {
    useStorageForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('removes the generated pages of both copies and keeps a note a person wrote', async () => {
    const wiki = put(
      join(folder, 'wiki', 'people', 'zephyr.md'),
      '---\ngenerated_by: "asktoto/1.0.0"\nresource: "../../.brain/entities/person/zephyr.json"\n---\n# Zephyr\n'
    )
    const page = put(join(brainDir(s), 'Second-Brain', 'people', 'zephyr.md'), generated)
    const note = put(join(brainDir(s), 'Second-Brain', 'people', 'my-note.md'), '# mine\n')

    expect(await removePublishedCopies(s)).toEqual({ ok: true })
    expect(existsSync(wiki)).toBe(false)
    expect(existsSync(page)).toBe(false)
    expect(existsSync(note)).toBe(true)
    expect(warned).toBe(0)
  })

  it('removes a generated page a person has typed into, as each page says', async () => {
    const brain = {
      index: { schema_version: 2, ingested: {}, warnings: [], revision: 1 },
      graph: { nodes: [], edges: [] },
      people: [],
      accounts: [],
      deals: [],
      meetings: [
        { source_file: 'zephyr.md', title24: 'Zephyr Kickoff', date: '2026-06-01', people: [], topics: [], signals: [] }
      ].map((m) => ({ ...m, commitments: [] }))
    } as unknown as BrainRead
    await runOkfDailyOrganize({ brainDir: brainDir(s), brain, nowMs: Date.parse('2026-06-02T12:00:00Z') })
    const dir = join(brainDir(s), 'Second-Brain', 'meetings')
    const page = join(dir, readdirSync(dir).filter((n) => n !== 'index.md')[0] as string)
    appendFileSync(page, 'my own line\n')

    expect(await removePublishedCopies(s)).toEqual({ ok: true })
    expect(existsSync(page)).toBe(false)
    expect(warned).toBe(0)
  })

  it('says so when a generated file cannot be removed', async () => {
    // A folder where the organizer's temporary file belongs cannot be unlinked, on any platform.
    put(join(brainDir(s), 'Second-Brain', '.okf-input.tmp.json', 'held'), 'x')

    expect(await removePublishedCopies(s)).toEqual({ ok: false })
    expect(warned).toBe(1)
  })
})
