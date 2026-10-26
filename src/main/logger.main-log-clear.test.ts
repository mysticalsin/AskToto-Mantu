/**
 * G95 P-06: erasing the application log removes the rotated generation as well, and the eraser can tell whether it is
 * still there. logger.ts sends a non-app process (this vitest worker) to a tmpdir, which is redirected to a fixture.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { root: mkdtempSync(join(tmpdir(), 'metis-main-log-clear-')) }
})

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  tmpdir: () => fixture.root
}))

import { clearMainLogFile, mainLogRotatedPresent } from './logger'

afterAll(() => rmSync(fixture.root, { recursive: true, force: true }))

describe('clearMainLogFile (G95 P-06)', () => {
  const dir = join(fixture.root, 'asktoto-nonapp-logs')

  it('removes main.old.log and empties main.log', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'main.log'), 'live line\n')
    writeFileSync(join(dir, 'main.old.log'), 'rotated line\n')
    expect(await mainLogRotatedPresent()).toBe(true)
    await clearMainLogFile()
    expect(existsSync(join(dir, 'main.old.log'))).toBe(false)
    expect(await mainLogRotatedPresent()).toBe(false)
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toBe('')
  })

  it('is quiet when there is no rotated file', async () => {
    await expect(clearMainLogFile()).resolves.toBeUndefined()
    expect(await mainLogRotatedPresent()).toBe(false)
  })
})
