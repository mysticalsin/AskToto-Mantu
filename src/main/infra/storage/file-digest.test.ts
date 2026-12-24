import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { hashFileInto, sha256OfFile } from './file-digest'

const dir = mkdtempSync(join(tmpdir(), 'metis-digest-'))
const BLOCK = 256 * 1024
const MB = 1024 * 1024
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Bytes that differ from block to block, so a block read twice or skipped changes the digest. */
const bytes = (length: number): Buffer => Buffer.from({ length }, (_, i) => (i * 31 + Math.floor(i / BLOCK) * 7) & 0xff)

describe('digest of a file', () => {
  it.each([0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 3 * BLOCK + 17])('is the digest of its %i bytes', async (length) => {
    const content = bytes(length)
    const path = join(dir, `${length}.bin`)
    writeFileSync(path, content)
    expect(await sha256OfFile(path)).toBe(createHash('sha256').update(content).digest('hex'))
  })

  it('continues a hash that already holds other bytes', async () => {
    const path = join(dir, 'rest.bin')
    writeFileSync(path, 'second half')
    const hash = createHash('sha512').update('first half, ')
    await hashFileInto(hash, path)
    expect(hash.digest('base64')).toBe(createHash('sha512').update('first half, second half').digest('base64'))
  })

  it('leaves no pile of memory behind, however large the file is', async () => {
    const path = join(dir, 'large.bin')
    writeFileSync(path, Buffer.alloc(48 * MB, 7))
    const before = process.memoryUsage().arrayBuffers
    let peak = before
    const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().arrayBuffers)), 1)
    await sha256OfFile(path)
    clearInterval(watch)
    expect(Math.max(peak, process.memoryUsage().arrayBuffers) - before).toBeLessThan(MB)
  })

  it('refuses a file that is not there', async () => {
    await expect(sha256OfFile(join(dir, 'missing.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
