import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { meetingAudioBase } from './meeting-audio-root'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMeetingAudioSpool, type MeetingAudioAudit, type SpoolKeyCustody } from './meeting-audio-spool'

const SR = 16_000
const STARTED = 1_800_000_000_000

const keys: SpoolKeyCustody = {
  generate: () => randomBytes(32),
  wrap: (key) => ({ ok: true, wrapped: 'F:' + key.toString('base64') }),
  unwrap: (wrapped) => ({ ok: true, key: Buffer.from(wrapped.slice(2), 'base64'), keychainRecovery: false }),
  writeFile: async (path, wrapped) => {
    writeFileSync(path, JSON.stringify({ v: 1, kLocal: wrapped }))
    return { ok: true }
  },
  readFile: async (path) => {
    try {
      return { ok: true, wrapped: (JSON.parse(readFileSync(path, 'utf8')) as { kLocal: string }).kLocal }
    } catch {
      return { ok: false, reason: 'missing' }
    }
  }
}

const tone = (samples: number, seed = 1): Int16Array =>
  Int16Array.from({ length: samples }, (_, i) => Math.round(Math.sin((i + seed) / 7) * 12_000))

let dir: string
let enabled: boolean
let owner: string | null
let now: number
let audit: ReturnType<typeof vi.fn<(record: MeetingAudioAudit) => void>>

function make(over: { budgetBytes?: number; canImprove?: () => Promise<boolean>; idleMs?: number } = {}) {
  return createMeetingAudioSpool({
    userDataPath: () => dir,
    enabled: () => enabled,
    currentOwnerKey: () => owner,
    keys,
    audit,
    now: () => now,
    ...over
  })
}

const rootOf = (): string => join(dir, 'meeting-audio')
const folders = (): string[] => (existsSync(rootOf()) ? readdirSync(rootOf()).filter((n) => /^\d+$/.test(n)) : [])

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'meeting-audio-'))
  enabled = true
  owner = 'owner-a'
  now = STARTED
  audit = vi.fn()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function collect(spool: ReturnType<typeof make>, speaker: 'you' | 'them') {
  const slabs = []
  for await (const slab of spool.read(STARTED, speaker, SR * 600)) slabs.push(slab)
  return slabs
}

describe('temporary meeting audio spool', () => {
  it('writes nothing at all when the setting is off', async () => {
    enabled = false
    const spool = make()
    expect(await spool.begin(STARTED)).toBe(false)
    expect(await spool.append(STARTED, 'you', STARTED, tone(100))).toBe(false)
    expect(folders()).toEqual([])
  })

  it('writes nothing when nothing could use the audio (no speech model)', async () => {
    const spool = make({ canImprove: async () => false })
    expect(await spool.begin(STARTED)).toBe(false)
    expect(folders()).toEqual([])
  })

  it('round-trips each channel and keeps the channels apart', async () => {
    const spool = make()
    expect(await spool.begin(STARTED)).toBe(true)
    expect(await spool.begin(STARTED)).toBe(true) // the second channel asks too
    const a = tone(2 * SR, 1)
    const b = tone(2 * SR, 99)
    await spool.append(STARTED, 'you', STARTED, a)
    await spool.append(STARTED, 'them', STARTED, b)
    await spool.append(STARTED, 'you', STARTED + 2000, tone(SR, 5))
    const info = await spool.finish(STARTED, '2026-11-25_100000-weekly.md')
    expect(info).toEqual({ samples: { you: 3 * SR, them: 2 * SR }, limited: false })
    const them = await collect(spool, 'them')
    expect(them).toHaveLength(1)
    expect(them[0].startMs).toBe(STARTED)
    expect(Array.from(them[0].pcm.slice(0, 5))).toEqual(Array.from(b.slice(0, 5)).map((v) => v / 32768))
    const you = await collect(spool, 'you')
    expect(you).toHaveLength(1) // two contiguous chunks form one slab
    expect(you[0].pcm.length).toBe(3 * SR)
  })

  it('does not re-key or extend a meeting that already has a spool (a resumed session)', async () => {
    const spool = make()
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    await spool.finish(STARTED, 'm.md')
    const again = make()
    expect(await again.begin(STARTED)).toBe(false)
    expect(await collect(again, 'you')).toHaveLength(1)
  })

  it('stores audio encrypted: no chunk contains the samples, and the manifest holds no content', async () => {
    const spool = make()
    await spool.begin(STARTED)
    const pcm = tone(SR)
    await spool.append(STARTED, 'you', STARTED, pcm)
    await spool.finish(STARTED, 'secret-title-2026.md')
    const folder = join(rootOf(), String(STARTED))
    const plain = Buffer.from(pcm.buffer, pcm.byteOffset, 4000)
    for (const name of readdirSync(folder)) {
      const raw = readFileSync(join(folder, name))
      expect(raw.includes(plain)).toBe(false)
    }
    const manifest = readFileSync(join(folder, 'manifest.json'), 'utf8')
    expect(manifest).not.toContain('secret-title')
    expect(manifest).not.toContain('owner-a')
    expect(Object.keys(JSON.parse(manifest) as object).sort()).toEqual(
      ['chunks', 'createdAt', 'file', 'limited', 'mac', 'owner', 'startedAt', 'state', 'v'].sort()
    )
  })

  it('starts a new slab at a gap (a pause) and keeps each slab at its own wall-clock start', async () => {
    const spool = make()
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(2 * SR))
    await spool.append(STARTED, 'you', STARTED + 60_000, tone(2 * SR)) // a minute later
    await spool.finish(STARTED, 'm.md')
    const slabs = await collect(spool, 'you')
    expect(slabs.map((s) => s.startMs)).toEqual([STARTED, STARTED + 60_000])
  })

  it('splits a long channel into slabs of about the requested size', async () => {
    const spool = make()
    await spool.begin(STARTED)
    for (let i = 0; i < 6; i++) await spool.append(STARTED, 'you', STARTED + i * 2000, tone(2 * SR, i))
    await spool.finish(STARTED, 'm.md')
    const slabs = []
    for await (const slab of spool.read(STARTED, 'you', 4 * SR)) slabs.push(slab.pcm.length)
    expect(slabs).toEqual([4 * SR, 4 * SR, 4 * SR])
  })

  it('skips a tampered chunk and a chunk moved to another position', async () => {
    const spool = make()
    await spool.begin(STARTED)
    for (let i = 0; i < 3; i++) await spool.append(STARTED, 'you', STARTED + i * 2000, tone(2 * SR, i))
    await spool.finish(STARTED, 'm.md')
    const folder = join(rootOf(), String(STARTED))
    const damaged = join(folder, 'you-00000001.bin')
    const raw = readFileSync(damaged)
    raw[40] ^= 0xff
    writeFileSync(damaged, raw)
    writeFileSync(join(folder, 'you-00000002.bin'), readFileSync(join(folder, 'you-00000000.bin'))) // replayed
    const slabs = await collect(spool, 'you')
    expect(slabs.reduce((n, s) => n + s.pcm.length, 0)).toBe(2 * SR)
  })

  it('stops spooling and says so when the storage budget is reached', async () => {
    const spool = make({ budgetBytes: 100_000 })
    await spool.begin(STARTED)
    expect(await spool.append(STARTED, 'you', STARTED, tone(SR))).toBe(true) // 32 KB
    expect(await spool.append(STARTED, 'you', STARTED + 1000, tone(SR))).toBe(true)
    expect(await spool.append(STARTED, 'you', STARTED + 2000, tone(SR))).toBe(true)
    expect(await spool.append(STARTED, 'you', STARTED + 3000, tone(SR))).toBe(false)
    expect(await spool.append(STARTED, 'you', STARTED + 4000, tone(10))).toBe(false)
    expect(audit).toHaveBeenCalledWith({ phase: 'spool-stopped', reason: 'storage-limit' })
    const info = await spool.finish(STARTED, 'm.md')
    expect(info?.limited).toBe(true)
    expect(await spool.info(STARTED)).toMatchObject({ limited: true })
  })

  it('does not begin when other spools already hold the budget', async () => {
    const big = make()
    await big.begin(STARTED)
    for (let i = 0; i < 3; i++) await big.append(STARTED, 'you', STARTED + i * 1000, tone(SR, i)) // about 96 KB
    await big.finish(STARTED, 'a.md')
    expect(await make({ budgetBytes: 90_000 }).begin(STARTED + 1)).toBe(false)
    expect(audit).toHaveBeenCalledWith({ phase: 'spool-stopped', reason: 'storage-limit' })
  })

  it('purges on owner change mid-meeting and when the setting is turned off mid-meeting', async () => {
    const spool = make()
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    owner = 'owner-b'
    expect(await spool.append(STARTED, 'you', STARTED + 1000, tone(SR))).toBe(false)
    expect(folders()).toEqual([])
    owner = 'owner-a'
    await spool.begin(STARTED + 5)
    await spool.append(STARTED + 5, 'you', STARTED, tone(SR))
    enabled = false
    expect(await spool.append(STARTED + 5, 'you', STARTED + 1000, tone(SR))).toBe(false)
    expect(folders()).toEqual([])
    expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'owner-change', files: expect.any(Number) })
    expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'setting-off', files: expect.any(Number) })
  })

  it('never reads a spool for a different owner', async () => {
    const spool = make()
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    await spool.finish(STARTED, 'm.md')
    owner = 'owner-b'
    expect(await spool.info(STARTED)).toBeNull()
    expect(await collect(spool, 'you')).toEqual([])
  })

  it('purges by saved file, by owner and everything', async () => {
    const spool = make()
    for (const [i, file] of ['a.md', 'b.md', 'c.md'].entries()) {
      await spool.begin(STARTED + i)
      await spool.append(STARTED + i, 'you', STARTED, tone(SR))
      await spool.finish(STARTED + i, file)
    }
    await spool.purgeForFile('b.md', 'meeting-deleted')
    expect(folders().sort()).toEqual([String(STARTED), String(STARTED + 2)])
    await spool.purgeOwnedBy('owner-a', 'owner-change')
    expect(folders()).toEqual([])
    await spool.begin(STARTED + 9)
    await spool.append(STARTED + 9, 'them', STARTED, tone(SR))
    await spool.purgeAll('erase')
    expect(folders()).toEqual([])
    expect(spool.activeMeetings()).toEqual([])
  })

  it('keeps another owner’s recent audio at launch and at later sweeps', async () => {
    const first = make()
    await first.begin(STARTED)
    await first.append(STARTED, 'you', STARTED, tone(SR))
    owner = 'owner-b'
    const later = make() // a new process, another account
    expect(await later.sweep({ previousProcess: true })).toBe(0)
    expect(await later.sweep()).toBe(0)
    expect(folders()).toEqual([String(STARTED)])
    now = STARTED + 25 * 60 * 60 * 1000
    expect(await later.sweep()).toBe(1) // the age limit still applies
  })

  it('keeps a recent spool at launch so the careful pass can still run', async () => {
    const first = make()
    await first.begin(STARTED)
    await first.append(STARTED, 'you', STARTED, tone(SR))
    await first.finish(STARTED, 'old.md')
    now = STARTED + 23 * 60 * 60 * 1000
    await first.begin(STARTED + 1) // still "recording": a crash leftover once this process is gone
    await first.append(STARTED + 1, 'you', now, tone(SR))
    now = STARTED + 25 * 60 * 60 * 1000
    const later = make() // a new process: no sessions in memory
    await later.begin(STARTED + 5)
    await later.append(STARTED + 5, 'you', now, tone(SR))
    await later.finish(STARTED + 5, 'recent.md')
    expect(await later.sweep()).toBe(2) // the expired one and the orphan; the recent one stays
    expect(folders()).toEqual([String(STARTED + 5)])
    expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'expired', files: expect.any(Number) })
    expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'orphan', files: expect.any(Number) })
    expect(await later.sweep({ previousProcess: true })).toBe(0) // launch keeps a ready spool for the careful pass
    expect(folders()).toEqual([String(STARTED + 5)])
  })

  it('removes an unreadable manifest folder, and never follows or deletes outside its root', async () => {
    const spool = make()
    await spool.begin(STARTED)
    writeFileSync(join(rootOf(), String(STARTED), 'manifest.json'), 'not json')
    await spool.finish(STARTED, 'x.md')
    writeFileSync(join(dir, 'outside.txt'), 'keep')
    await spool.purgeAll('erase')
    expect(existsSync(join(dir, 'outside.txt'))).toBe(true)
  })

  it('audits phases, reasons and counts only', async () => {
    const spool = make()
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    await spool.finish(STARTED, 'private-name.md')
    await spool.purge(STARTED, 'pass-complete')
    const events = audit.mock.calls.map(([record]) => record)
    expect(events.map((e) => e.phase)).toEqual(['spool-started', 'spooled', 'purged'])
    const text = JSON.stringify(events)
    expect(text).not.toContain('private-name')
    expect(text).not.toContain('owner-a')
  })

  it('turning the setting off deletes waiting audio and stops a pass (info, read and sweep)', async () => {
    const spool = make()
    for (const id of [STARTED, STARTED + 1, STARTED + 2]) {
      await spool.begin(id)
      await spool.append(id, 'you', STARTED, tone(2 * SR))
      await spool.finish(id, `${id}.md`)
    }
    enabled = false
    expect(await spool.info(STARTED)).toBeNull()
    expect(folders().sort()).toEqual([String(STARTED + 1), String(STARTED + 2)])
    const slabs = []
    for await (const slab of spool.read(STARTED + 1, 'you', SR * 600)) slabs.push(slab)
    expect(slabs).toEqual([])
    expect(folders()).toEqual([String(STARTED + 2)])
    expect(await spool.sweep()).toBe(1)
    expect(folders()).toEqual([])
    expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'setting-off', files: expect.any(Number) })
  })

  it('stops a read that is under way when the setting is turned off', async () => {
    const spool = make()
    await spool.begin(STARTED)
    for (let i = 0; i < 3; i++) await spool.append(STARTED, 'you', STARTED + i * 2000, tone(2 * SR, i))
    await spool.finish(STARTED, 'm.md')
    const read = spool.read(STARTED, 'you', 2 * SR)
    await read.next()
    enabled = false
    await expect(read.next()).rejects.toThrow()
  })

  it('treats a live session that stopped sending chunks as an orphan: swept, and not counted as a live meeting', async () => {
    const spool = make({ idleMs: 10 * 60 * 1000 })
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    expect(spool.activeMeetings()).toEqual([STARTED])
    now += 9 * 60 * 1000
    expect(await spool.sweep()).toBe(0)
    expect(spool.activeMeetings()).toEqual([STARTED])
    now += 2 * 60 * 1000
    expect(spool.activeMeetings()).toEqual([]) // idle: no longer pauses the careful pass
    expect(await spool.sweep()).toBe(1)
    expect(folders()).toEqual([])
    expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'orphan', files: expect.any(Number) })
  })

  it('a session that keeps appending is never idle', async () => {
    const spool = make({ idleMs: 10 * 60 * 1000 })
    await spool.begin(STARTED)
    for (let i = 0; i < 5; i++) {
      now += 8 * 60 * 1000
      await spool.append(STARTED, 'you', now, tone(SR))
      expect(await spool.sweep()).toBe(0)
    }
    expect(spool.activeMeetings()).toEqual([STARTED])
  })

  it('keys the manifest digests: not a plain SHA-256 of the file name or owner key', async () => {
    const { createHash } = await import('node:crypto')
    const spool = make()
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    await spool.finish(STARTED, 'weekly.md')
    const manifest = JSON.parse(readFileSync(join(rootOf(), String(STARTED), 'manifest.json'), 'utf8')) as {
      file: string
      owner: string
    }
    const plain = (v: string): string => createHash('sha256').update(v).digest('hex').slice(0, 32)
    expect(manifest.file).not.toBe(plain('weekly.md'))
    expect(manifest.owner).not.toBe(plain('owner-a'))
    await spool.purgeForFile('weekly.md', 'meeting-deleted') // still found by the keyed digest
    expect(folders().filter((f) => /^\d+$/.test(f))).toEqual([])
  })
  // SEC-03 item 3: the manifest is authenticated with the per-install secret; a tampered or forged one is rejected.
  describe('manifest authentication', () => {
    const manifestPath = (): string => join(rootOf(), String(STARTED), 'manifest.json')
    async function ready() {
      const spool = make()
      await spool.begin(STARTED)
      await spool.append(STARTED, 'you', STARTED, tone(SR))
      await spool.finish(STARTED, 'weekly.md')
      return spool
    }
    const tamper: Array<[string, (m: Record<string, unknown>) => Record<string, unknown>]> = [
      [
        'a changed creation time (retention stretched)',
        (m) => ({ ...m, createdAt: (m.createdAt as number) + 3_600_000 })
      ],
      ['a changed limited flag', (m) => ({ ...m, limited: true })],
      ['a changed chunk count', (m) => ({ ...m, chunks: { you: 7, them: 0 } })],
      ['a missing mac', ({ mac: _mac, ...rest }) => rest]
    ]

    it('reads an untouched manifest', async () => {
      const spool = await ready()
      expect(await spool.info(STARTED)).toEqual({ samples: { you: SR, them: 0 }, limited: false })
    })

    it.each(tamper)('rejects %s: no info, no audio read', async (_name, change) => {
      const spool = await ready()
      const original = JSON.parse(readFileSync(manifestPath(), 'utf8')) as Record<string, unknown>
      writeFileSync(manifestPath(), JSON.stringify(change(original)))
      expect(await spool.info(STARTED)).toBeNull()
      expect(await collect(spool, 'you')).toEqual([])
    })

    it('removes a tampered spool at the next sweep as unreadable', async () => {
      const spool = await ready()
      const original = JSON.parse(readFileSync(manifestPath(), 'utf8')) as { createdAt: number }
      writeFileSync(manifestPath(), JSON.stringify({ ...original, createdAt: original.createdAt + 1 }))
      expect(await spool.sweep()).toBe(1)
      expect(audit).toHaveBeenCalledWith({ phase: 'purged', reason: 'unreadable', files: expect.any(Number) })
      expect(folders()).toEqual([])
    })

    it('rejects a manifest copied from another spool', async () => {
      const spool = await ready()
      const other = STARTED + 1
      await spool.begin(other)
      await spool.append(other, 'you', other, tone(SR))
      await spool.finish(other, 'other.md')
      const donor = readFileSync(manifestPath(), 'utf8')
      writeFileSync(join(rootOf(), String(other), 'manifest.json'), donor)
      expect(await spool.info(other)).toBeNull()
    })
  })

  // SEC-03 item 1: on Windows the spool lives under %LOCALAPPDATA%, never under roaming %APPDATA%.
  it('writes under the injected Windows local folder and nothing under the roaming userData', async () => {
    const roaming = join(dir, 'AppData', 'Roaming', 'Metis')
    const local = join(dir, 'AppData', 'Local')
    const spool = createMeetingAudioSpool({
      userDataPath: () => meetingAudioBase(roaming, 'win32', local),
      enabled: () => true,
      currentOwnerKey: () => owner,
      keys,
      audit,
      now: () => now
    })
    await spool.begin(STARTED)
    await spool.append(STARTED, 'you', STARTED, tone(SR))
    await spool.finish(STARTED, 'weekly.md')
    expect(existsSync(join(local, 'Metis', 'meeting-audio', String(STARTED), 'manifest.json'))).toBe(true)
    expect(existsSync(roaming)).toBe(false)
  })
})
