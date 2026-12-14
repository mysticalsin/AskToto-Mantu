import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  FEEDBACK_CRASH_ACK,
  FEEDBACK_CRASH_EVIDENCE_MAX_AGE_MS,
  FEEDBACK_CRASH_OFFER_WINDOW_MS,
  crashMeta,
  crashOffer,
  decideCrashOffer,
  nodeCrashIo,
  writeCrashAck,
  type CrashIo
} from './crash-offer'

const HOUR = 60 * 60 * 1000
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'feedback-crash-'))
  dirs.push(dir)
  return dir
}

describe('crash offer rule', () => {
  it('does not offer after a clean quit or an unknown first launch', () => {
    expect(
      decideCrashOffer({
        prevShutdown: 'clean',
        earlyDeath: false,
        evidenceMtimeMs: 10,
        ackAtMs: null,
        nowMs: 10
      })
    ).toBe(false)
    expect(
      decideCrashOffer({
        prevShutdown: 'unknown',
        earlyDeath: true,
        evidenceMtimeMs: 10,
        ackAtMs: null,
        nowMs: 10
      })
    ).toBe(false)
    expect(
      decideCrashOffer({
        prevShutdown: 'clean',
        earlyDeath: true,
        evidenceMtimeMs: 10,
        ackAtMs: null,
        nowMs: 10
      })
    ).toBe(false)
  })

  it('does not offer an unclean exit without new evidence', () => {
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: false,
        evidenceMtimeMs: null,
        ackAtMs: null,
        nowMs: 10
      })
    ).toBe(false)
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: false,
        evidenceMtimeMs: 5,
        ackAtMs: 9,
        nowMs: 20
      })
    ).toBe(false)
    // Stale crash logs (> 1 hour old) must never pop up "Métis closed unexpectedly" after an OS reboot.
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: false,
        evidenceMtimeMs: 1_000,
        ackAtMs: null,
        nowMs: 1_000 + FEEDBACK_CRASH_EVIDENCE_MAX_AGE_MS + 1
      })
    ).toBe(false)
  })

  it('offers once for a new crash log, then stops after acknowledgement', () => {
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: false,
        evidenceMtimeMs: 50,
        ackAtMs: null,
        nowMs: 60
      })
    ).toBe(true)
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: false,
        evidenceMtimeMs: 50,
        ackAtMs: 60,
        nowMs: 61
      })
    ).toBe(false)
  })

  it('offers for an early death on an unclean exit', () => {
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: true,
        evidenceMtimeMs: null,
        ackAtMs: null,
        nowMs: 10
      })
    ).toBe(true)
  })

  it('does not offer a second time inside 24 hours', () => {
    const ack = 1_000
    const now = ack + FEEDBACK_CRASH_OFFER_WINDOW_MS - 1
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: true,
        evidenceMtimeMs: now,
        ackAtMs: ack,
        nowMs: now
      })
    ).toBe(false)
    const later = ack + FEEDBACK_CRASH_OFFER_WINDOW_MS + 1
    expect(
      decideCrashOffer({
        prevShutdown: 'unclean',
        earlyDeath: false,
        evidenceMtimeMs: later,
        ackAtMs: ack,
        nowMs: later
      })
    ).toBe(true)
  })
})

describe('crash artefacts on disk', () => {
  it('offers for a new crash log once, writes the ack mode 600, then stays quiet', async () => {
    const dir = await tempDir()
    const log = join(dir, 'crash-1.log')
    await writeFile(log, 'trace', { mode: 0o600 })
    const now = Date.now()
    await utimes(log, now / 1000, now / 1000)
    const readFile = vi.fn(nodeCrashIo.readFile)
    const io: CrashIo = { ...nodeCrashIo, readFile }
    expect(
      await crashOffer({ userData: dir, prevShutdown: 'unclean', earlyDeath: false, nowMs: now + 1000, io })
    ).toBe(true)
    await writeCrashAck(dir, now + 1000, io)
    const info = await stat(join(dir, FEEDBACK_CRASH_ACK))
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(0o600)
    expect(
      await crashOffer({ userData: dir, prevShutdown: 'unclean', earlyDeath: false, nowMs: now + 2000, io })
    ).toBe(false)
    expect(readFile.mock.calls.every(([path]) => !String(path).endsWith('.dmp'))).toBe(true)
  })

  it('returns at most 5 dump names, sizes and mtimes and never reads dump bytes', async () => {
    const dir = await tempDir()
    const crashpad = join(dir, 'Crashpad', 'reports')
    await mkdir(crashpad, { recursive: true })
    const sentinel = 'DUMP-BYTES-SENTINEL'
    for (let i = 0; i < 6; i += 1) {
      const path = join(crashpad, `dump-${i}.dmp`)
      await writeFile(path, `${sentinel}-${i}`)
      const when = 1_700_000_000 + i
      await utimes(path, when, when)
    }
    const readFile = vi.fn(nodeCrashIo.readFile)
    const meta = await crashMeta(dir, { ...nodeCrashIo, readFile })
    expect(meta.dumps).toHaveLength(5)
    expect(meta.dumps.map((dump) => dump.name)).not.toContain('dump-0.dmp')
    expect(meta.dumps[0]).toMatchObject({ name: 'dump-5.dmp' })
    expect(meta.dumps.every((dump) => dump.bytes > 0 && dump.mtime.includes('T'))).toBe(true)
    expect(JSON.stringify(meta)).not.toContain(sentinel)
    expect(readFile).not.toHaveBeenCalled()
    const src = readModuleSource(__dirname, './crash-offer').text
    const start = src.indexOf('export async function crashMeta')
    const end = src.indexOf('export async function', start + 10)
    expect(src.slice(start, end)).not.toMatch(/readFile/)
  })

  it('counts a crash log and an early-death offer from the folder', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'crash-9.log'), 'x')
    expect(await crashOffer({ userData: dir, prevShutdown: 'unclean', earlyDeath: true, nowMs: Date.now() })).toBe(true)
    expect(HOUR).toBeGreaterThan(0)
  })
})
