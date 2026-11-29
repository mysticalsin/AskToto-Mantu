/**
 * G95 P-06: erasing the application log removes the rotated generation as well, and the eraser can tell whether it is
 * still there. logger.ts sends a non-app process (this vitest worker) to a tmpdir, which is redirected to a fixture.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

import { clearMainLogFile, mainLog, mainLogRotatedPresent } from './logger'

/** The directory the logger actually writes, including an isolate sandbox that sets ASKTOTO_USERDATA. */
function liveLogDir(): string {
  return dirname(mainLog.transports.file.getFile().path)
}

afterAll(() => rmSync(fixture.root, { recursive: true, force: true }))

describe('clearMainLogFile (G95 P-06)', () => {
  it('removes main.old.log and empties main.log', async () => {
    const dir = liveLogDir()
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
