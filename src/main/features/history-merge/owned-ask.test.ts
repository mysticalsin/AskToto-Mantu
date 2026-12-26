import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { isOwnedMeetingFile } from '../../meeting-privacy'

const id = `c_${'ab'.repeat(16)}`

describe('ask files are owned meeting-folder files', () => {
  it('erasure can remove an ask copy and still leaves an unrelated file', async () => {
    useStorageForTests()
    const folder = mkdtempSync(join(tmpdir(), 'metis-ask-owned-'))
    const ask = `ask-${id}.md`
    writeFileSync(join(folder, ask), '---\ntype: ask\nmode: ask\n---\n{"turns":[],"attachments":[]}\n')
    writeFileSync(join(folder, 'recipe.md'), '---\ntype: recipe\n---\nSoup\n')
    expect(await isOwnedMeetingFile(folder, ask)).toBe(true)
    expect(await isOwnedMeetingFile(folder, 'recipe.md')).toBe(false)
  })
})
