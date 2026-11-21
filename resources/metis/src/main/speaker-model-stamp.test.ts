import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { modelStamp } from './speaker-model-stamp'

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-stamp-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('modelStamp', () => {
  it('an installed model that does not match the pinned sha yields a null stamp, the pinned one yields its checksum', async () => {
    const other = join(dir, 'other.onnx')
    const pinned = join(dir, 'pinned.onnx')
    writeFileSync(other, 'some other model')
    writeFileSync(pinned, 'the pinned model')
    expect(await modelStamp(other, sha('the pinned model'))).toBeNull()
    expect(await modelStamp(pinned, sha('the pinned model'))).toBe(sha('the pinned model'))
  })

  it('is null while the model file is missing, and sees it once it is provisioned', async () => {
    const path = join(dir, 'late.onnx')
    expect(await modelStamp(path, sha('late model'))).toBeNull()
    writeFileSync(path, 'late model')
    expect(await modelStamp(path, sha('late model'))).toBe(sha('late model'))
  })

  it('hashes a file once and remembers a match', async () => {
    const path = join(dir, 'once.onnx')
    writeFileSync(path, 'first bytes')
    expect(await modelStamp(path, sha('first bytes'))).toBe(sha('first bytes'))
    writeFileSync(path, 'replaced bytes')
    expect(await modelStamp(path, sha('first bytes'))).toBe(sha('first bytes'))
  })
})
