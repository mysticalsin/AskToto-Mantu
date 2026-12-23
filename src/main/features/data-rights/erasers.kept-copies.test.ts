/** "Delete all my data" removes the open account's kept meeting copies, and nobody else's. */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { eraseDeleteAllResidue, type ErasureHost } from './erasers'

vi.mock('electron')

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

describe('the copies kept while the meetings folder refused a save', () => {
  it('leaves the copy of another account where it is', async () => {
    const user = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-kept-')))
    roots.push(user)
    const kept = join(user, 'unsaved-meetings')
    mkdirSync(join(user, 'meetings'), { recursive: true })
    mkdirSync(kept)
    const mine = '.autosave-draft-2026-10-21_150000-000.md'
    const other = `.autosave-draft-2026-10-21_160000-000~u-${'b'.repeat(24)}.md`
    writeFileSync(join(kept, mine), 'mine')
    writeFileSync(join(kept, other), 'theirs')
    const host = {
      userData: () => user,
      partitionId: () => 'legacy',
      brainRoot: () => join(user, 'meetings', '.brain')
    }

    expect(await eraseDeleteAllResidue(host as unknown as ErasureHost)).toEqual({ ok: true, failed: [] })

    expect(readdirSync(kept)).toEqual([other])
  })
})
