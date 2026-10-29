import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectFile } from './inspect'

let dir = ''
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'inspect-')))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('inspectFile real-location checks (S-18, S-19)', () => {
  it('refuses a file reached through a symlinked parent that points into a protected folder', async () => {
    await mkdir(join(dir, '.ssh'))
    await writeFile(join(dir, '.ssh', 'notes.txt'), 'x')
    await symlink(join(dir, '.ssh'), join(dir, 'shortcut'))
    const r = await inspectFile(join(dir, 'shortcut', 'notes.txt'))
    expect(r).toMatchObject({ ok: false, reason: 'protected-location' })
  })

  it('still accepts the same file at its ordinary location', async () => {
    await writeFile(join(dir, 'notes.txt'), 'x')
    expect((await inspectFile(join(dir, 'notes.txt'))).ok).toBe(true)
  })

  it('refuses a file larger than the remaining turn budget from its size, before reading it', async () => {
    await writeFile(join(dir, 'big.txt'), Buffer.alloc(1000, 97))
    expect(await inspectFile(join(dir, 'big.txt'), () => false, 999)).toMatchObject({
      ok: false,
      reason: 'turn-too-large'
    })
    expect((await inspectFile(join(dir, 'big.txt'), () => false, 1000)).ok).toBe(true)
  })
})
