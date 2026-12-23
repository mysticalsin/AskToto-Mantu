import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { continuesPart, openResumablePart } from './resumable-part'

let dir = ''

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('a cut download whose next reply does not continue it', () => {
  it('starts over on the try after, instead of failing the same way for good', async () => {
    dir = await mkdtemp(join(tmpdir(), 'metis-part-'))
    const path = join(dir, 'model.part')
    await writeFile(path, 'abcd')
    const part = await openResumablePart(path, 10)
    const reply = new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-9/10' } })

    await expect(async () => continuesPart(reply, part)).rejects.toThrow('HTTP 206')
    expect((await openResumablePart(path, 10)).have).toBe(0)
  })
})
