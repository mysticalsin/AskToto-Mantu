import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackDecryptedTemp } from './decrypted-temps'
import { removeMeetingFile } from './meeting-files'

vi.mock('electron')

describe('removeMeetingFile and the decrypted temp copies', () => {
  let folder: string
  let temp: string

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-meeting-files-'))
    temp = mkdtempSync(join(tmpdir(), 'asktoto-meeting-files-'))
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    rmSync(temp, { recursive: true, force: true })
  })

  it('removing a meeting file deletes the decrypted copies made from it and keeps every other copy', async () => {
    for (const name of ['a.md', 'b.md', 'index.md']) writeFileSync(join(folder, name), 'x')
    const [a1, a2, b1, m1] = ['a1.md', 'a2.md', 'b1.md', 'm1.md'].map((name) => join(temp, name))
    for (const copy of [a1, a2, b1, m1]) writeFileSync(copy, 'cleartext')
    trackDecryptedTemp(join(folder, 'a.md'), a1)
    trackDecryptedTemp(join(folder, 'a.md'), a2)
    trackDecryptedTemp(join(folder, 'b.md'), b1)

    await removeMeetingFile(folder, 'a.md')

    expect(existsSync(a1)).toBe(false)
    expect(existsSync(a2)).toBe(false)
    expect(existsSync(b1)).toBe(true)
    expect(existsSync(join(folder, 'a.md'))).toBe(false)

    await removeMeetingFile(folder, 'index.md')
    expect(existsSync(b1)).toBe(true)

    trackDecryptedTemp(join(folder, 'missing.md'), m1)
    await expect(removeMeetingFile(folder, 'missing.md')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(existsSync(m1)).toBe(true)
  })

  it('a copy already gone does not fail the removal', async () => {
    writeFileSync(join(folder, 'a.md'), 'x')
    const a1 = join(temp, 'a1.md')
    writeFileSync(a1, 'cleartext')
    trackDecryptedTemp(join(folder, 'a.md'), join(temp, 'never-written.md'))
    trackDecryptedTemp(join(folder, 'a.md'), a1)

    await expect(removeMeetingFile(folder, 'a.md')).resolves.toBeUndefined()

    expect(existsSync(a1)).toBe(false)
  })
})
