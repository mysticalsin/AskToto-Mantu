/**
 * The real inbox writer over a TEMP meetings root. Nothing outside the temp root may be touched: the settings pin the
 * folder, a decoy sibling must stay empty, and every file created is listed and checked to sit under the root.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { resolveMeetingsFolder } from '../../infra/storage/paths'
import { INBOX_DIR, createMeetingsInbox, inboxFileName, renderInboxNote } from './inbox'
import { PKG_ID_1, PKG_ID_2, samplePackage } from './__fixtures__/package-fixtures'

vi.mock('electron')

function tree(base: string, dir: string = base): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...tree(base, p))
    else out.push(relative(base, p))
  }
  return out.sort()
}

describe('meetings-root inbox writer', () => {
  let sandbox: string
  let root: string
  let decoy: string
  let settings: Settings

  beforeEach(() => {
    useStorageForTests()
    sandbox = mkdtempSync(join(tmpdir(), 'metis-inbox-test-'))
    root = join(sandbox, 'Meetings')
    decoy = join(sandbox, 'Decoy')
    mkdirSync(root)
    mkdirSync(decoy)
    settings = { meetingsFolder: root, encryptTranscripts: false } as Settings
  })
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }))

  it('resolves to the pinned temp root, which lives under the (sandboxed) temp directory', () => {
    expect(resolveMeetingsFolder(settings)).toBe(root)
    expect(root.startsWith(tmpdir())).toBe(true)
  })

  it('writes the note once under Inbox/ with a deterministic name and the markdown intact', async () => {
    const inbox = createMeetingsInbox(() => settings)
    const pkg = samplePackage()
    expect(await inbox.has(PKG_ID_1)).toBe(false)
    await inbox.write(pkg)
    expect(await inbox.has(PKG_ID_1)).toBe(true)
    const file = join(root, INBOX_DIR, inboxFileName(PKG_ID_1))
    const text = readFileSync(file, 'utf8')
    expect(text).toBe(renderInboxNote(pkg))
    expect(text.startsWith('---\ntype: meeting-notes\nsource: Métis meeting participant\ntitle: "Launch sync"\n')).toBe(
      true
    )
    expect(text).toContain('## Your action items\n\n- Send the launch checklist')
    expect(text).toContain('## Transcript')
  })

  it('is write-once: a second write of the same package changes nothing, even if the user edited the note', async () => {
    const inbox = createMeetingsInbox(() => settings)
    await inbox.write(samplePackage())
    const file = join(root, INBOX_DIR, inboxFileName(PKG_ID_1))
    writeFileSync(file, 'edited by the user')
    await inbox.write(samplePackage())
    expect(readFileSync(file, 'utf8')).toBe('edited by the user')
    await inbox.write(samplePackage({ packageId: PKG_ID_2 }))
    expect(readdirSync(join(root, INBOX_DIR)).sort()).toEqual([inboxFileName(PKG_ID_1), inboxFileName(PKG_ID_2)])
  })

  it('touches nothing outside the temp meetings root', async () => {
    const before = tree(sandbox)
    const inbox = createMeetingsInbox(() => settings)
    await inbox.write(samplePackage())
    const created = tree(sandbox).filter((f) => !before.includes(f))
    expect(created.length).toBeGreaterThan(0)
    for (const f of created) expect(f.startsWith(`Meetings${sep}`)).toBe(true)
    expect(readdirSync(decoy)).toEqual([])
    expect(created.some((f) => f.includes(`Meetings${sep}${INBOX_DIR}${sep}participant-notes-`))).toBe(true)
  })

  it('refuses an id that could escape the folder', async () => {
    const inbox = createMeetingsInbox(() => settings)
    await expect(inbox.write(samplePackage({ packageId: '../../escape' } as never))).rejects.toThrow()
    expect(await inbox.has('../../escape')).toBe(false)
    expect(readdirSync(decoy)).toEqual([])
    expect(() => inboxFileName('../x')).toThrow()
  })

  it('quotes a hostile title as a YAML scalar', () => {
    const note = renderInboxNote(samplePackage({ title: 'a"\nstatus: owned' }))
    expect(note).toContain('title: "a\\"\\nstatus: owned"')
    expect(note.split('\n').filter((l) => l.startsWith('status:'))).toEqual(['status: inbox'])
  })
})
