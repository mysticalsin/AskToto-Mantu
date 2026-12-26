import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectBytes, inspectFile, isProtectedByName } from './inspect'

const SEED = 20261128
const RUNS = 200
const SLOW = 40
const PROTECTED = ['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.docker', '.gcloud', 'keychains']
const EXECUTABLE = [
  'exe',
  'dll',
  'bat',
  'cmd',
  'com',
  'msi',
  'scr',
  'ps1',
  'vbs',
  'sh',
  'bash',
  'zsh',
  'command',
  'app',
  'pkg',
  'dmg',
  'jar',
  'bin',
  'so',
  'dylib',
  'apk',
  'js',
  'mjs',
  'py',
  'rb',
  'pl',
  'lnk',
  'url',
  'desktop'
]
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'inspect-inv-')))
  dirs.push(dir)
  return dir
}

describe('INV-49 attachment inspect', () => {
  it('INV-49 bug class: a protected directory segment is refused before any read', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...PROTECTED), fc.constantFrom('txt', 'md', 'png'), async (segment, ext) => {
        const claimed = `/tmp/${segment}/note.${ext}`
        const result = await inspectFile(claimed)
        return isProtectedByName(claimed) && result.ok === false && result.reason === 'protected-location'
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-49 a protected segment matches in either slash style and any letter case', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROTECTED), fc.string({ maxLength: 12 }), fc.boolean(), (segment, tail, upper) => {
        const name = upper ? segment.toUpperCase() : segment
        const posix = isProtectedByName(`/home/person/${name}/${tail}.txt`)
        const win = isProtectedByName(`C:\\Users\\person\\${name}\\${tail}.txt`)
        return posix && win
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-49 bug class: an executable extension is refused without opening the path', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...EXECUTABLE), async (ext) => {
        const result = await inspectFile(`/tmp/dropped.${ext}`)
        return result.ok === false && result.reason === 'executable'
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-49 executable magic and a non-image buffer are refused in memory', () => {
    const heads = [
      Buffer.from([0x4d, 0x5a, 0x00, 0x00]),
      Buffer.from([0x7f, 0x45, 0x4c, 0x46]),
      Buffer.from([0x23, 0x21, 0x2f, 0x62]),
      Buffer.from([0xfe, 0xed, 0xfa, 0xce]),
      Buffer.from([0xca, 0xfe, 0xba, 0xbe])
    ]
    for (const head of heads) expect(inspectBytes('clip', head)).toMatchObject({ ok: false, reason: 'executable' })
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 16 }), (bytes) => {
        const data = Buffer.from(bytes)
        const result = inspectBytes('clip', data)
        if (result.ok) return result.kind === 'image' && result.bytes === data.length
        return result.reason === 'executable' || result.reason === 'not-an-image' || result.reason === 'empty'
      }),
      { seed: SEED, numRuns: RUNS }
    )
    expect(inspectBytes('clip', Buffer.alloc(0))).toMatchObject({ ok: false, reason: 'empty' })
  })

  it('INV-49 a relative path, a NUL, and a final-component symlink are refused', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,8}$/), async (name) => {
        const relative = await inspectFile(`${name}.txt`)
        const nul = await inspectFile(`/tmp/${name}\u0000.txt`)
        return (
          relative.ok === false &&
          relative.reason === 'invalid' &&
          nul.ok === false &&
          nul.reason === 'invalid'
        )
      }),
      { seed: SEED, numRuns: SLOW }
    )
    const dir = await scratch()
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,8}$/), async (stem) => {
        const file = join(dir, `${stem}.txt`)
        const link = join(dir, `${stem}-link.txt`)
        await writeFile(file, 'leaf')
        await symlink(file, link)
        const result = await inspectFile(link)
        await rm(link, { force: true })
        await rm(file, { force: true })
        return result.ok === false && result.reason === 'symlink'
      }),
      { seed: SEED, numRuns: SLOW }
    )
  })

  it('INV-49 a symlinked parent that is not protected still reads the leaf', async () => {
    const dir = await scratch()
    const real = join(dir, 'real')
    await mkdir(real)
    await writeFile(join(real, 'notes.txt'), 'kept')
    await symlink(real, join(dir, 'via'))
    const result = await inspectFile(join(dir, 'via', 'notes.txt'))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.data.toString()).toBe('kept')
  })

  it('INV-49 an empty file and a non-UTF-8 text file are refused', async () => {
    const dir = await scratch()
    await writeFile(join(dir, 'empty.txt'), '')
    await writeFile(join(dir, 'bad.txt'), Buffer.from([0xff, 0xfe, 0xfd]))
    expect(await inspectFile(join(dir, 'empty.txt'))).toMatchObject({ ok: false, reason: 'empty' })
    expect(await inspectFile(join(dir, 'bad.txt'))).toMatchObject({ ok: false, reason: 'unreadable' })
  })

  it('INV-49 a symlinked parent into a protected directory is refused', async () => {
    const dir = await scratch()
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...PROTECTED), async (segment) => {
        const hidden = join(dir, segment)
        const via = join(dir, `via-${segment}`)
        await mkdir(hidden, { recursive: true })
        await writeFile(join(hidden, 'notes.txt'), 'x')
        await rm(via, { force: true })
        await symlink(hidden, via)
        const result = await inspectFile(join(via, 'notes.txt'))
        await rm(via, { force: true })
        return result.ok === false && result.reason === 'protected-location'
      }),
      { seed: SEED, numRuns: PROTECTED.length }
    )
  })
})
