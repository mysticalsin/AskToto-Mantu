import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { meetingAudioBase } from './meeting-audio-root'
import { createCarefulPassService, type CarefulPassService } from './careful-pass-service'
import { createMeetingAudioSpool, type MeetingAudioSpool, type SpoolKeyCustody } from './meeting-audio-spool'

const SR = 16_000
const STARTED = 1_800_000_000_000
const FILE = 'm.md'
const OTHER = 'other.md'
const TOKEN = 'slab-token-ax7'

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

/** Same voiced bursts the careful pass already keeps: 220 Hz, amplitude-modulated, with silence between. Not speech. */
function sine(): Int16Array {
  const out = new Int16Array(Math.round(12 * SR))
  for (const from of [0.5, 5, 9.5]) {
    for (let i = Math.round(from * SR); i < Math.round((from + 2.5) * SR); i++) {
      const t = i / SR
      out[i] = Math.round(0.3 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) * 32_767)
    }
  }
  return out
}

let dir: string
let enabled: boolean
let owner: string | null
let dataRoot: () => string

function make(): MeetingAudioSpool {
  return createMeetingAudioSpool({
    userDataPath: () => dataRoot(),
    enabled: () => enabled,
    currentOwnerKey: () => owner,
    keys,
    audit: () => undefined,
    now: () => STARTED
  })
}

const audioRoot = (): string => join(dataRoot(), 'meeting-audio')
const folders = (): string[] => {
  if (!existsSync(audioRoot())) return []
  return readdirSync(audioRoot()).filter((name) => /^\d+$/.test(name))
}
const binNames = (startedAt = STARTED): string[] => {
  const folder = join(audioRoot(), String(startedAt))
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.bin')) : []
}

interface Harness {
  service: CarefulPassService
  written: TranscriptLine[][]
  binsAtWrite: () => string[] | null
  decodes: () => number
  dispose: () => void
}

function harness(
  spool: MeetingAudioSpool,
  over: {
    lines?: TranscriptLine[]
    modelReady?: () => Promise<boolean>
    writeLines?: (file: string, lines: TranscriptLine[]) => Promise<boolean>
    transcribe?: () => Promise<string>
    sleep?: () => Promise<void>
  } = {}
): Harness {
  const written: TranscriptLine[][] = []
  let bins: string[] | null = null
  let decodes = 0
  let service: CarefulPassService
  service = createCarefulPassService({
    spool,
    readMeeting: async () => ({ ok: true, lines: over.lines ?? [] }),
    writeLines: async (file, lines) => {
      bins = binNames()
      written.push(lines.map((line) => ({ ...line })))
      return over.writeLines ? over.writeLines(file, lines) : true
    },
    transcribe: async () => {
      decodes += 1
      return over.transcribe ? over.transcribe() : TOKEN
    },
    clean: (text) => text,
    modelReady: over.modelReady ?? (async () => true),
    readPower: async () => ({ onBattery: false }),
    sleep: over.sleep ?? (async () => undefined),
    yieldToUi: async () => undefined
  })
  return {
    service,
    written,
    binsAtWrite: () => bins,
    decodes: () => decodes,
    dispose: () => service.dispose()
  }
}

async function spoolReady(spool: MeetingAudioSpool, startedAt = STARTED, file = FILE): Promise<void> {
  expect(await spool.begin(startedAt)).toBe(true)
  expect(await spool.append(startedAt, 'you', startedAt, sine())).toBe(true)
  expect(await spool.finish(startedAt, file)).not.toBeNull()
}

/** What a relaunch has to do: the launch sweep, then the careful-pass seam on a new spool object. */
async function relaunch(
  spool: MeetingAudioSpool,
  service: CarefulPassService,
  startedAt = STARTED,
  file = FILE
): Promise<void> {
  await spool.sweep({ previousProcess: true })
  await service.schedule(startedAt, file)
  await service.idle()
}

function expectTokenBeforeDelete(h: Harness, startedAt = STARTED): void {
  expect(h.written.flatMap((lines) => lines.map((line) => line.text))).toContain(TOKEN)
  expect(h.binsAtWrite()?.length ?? 0).toBeGreaterThan(0)
  expect(binNames(startedAt)).toEqual([])
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crash-audio-'))
  enabled = true
  owner = 'owner-a'
  dataRoot = () => dir
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('crash audio is recovered before it is deleted', () => {
  it('writes the stub token onto the meeting before a finished spool is deleted', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service)
    expectTokenBeforeDelete(h)
    expect(h.decodes()).toBeGreaterThan(0)
  })

  it('recovers samples that were still recording, then deletes the chunks', async () => {
    const first = make()
    expect(await first.begin(STARTED)).toBe(true)
    expect(await first.append(STARTED, 'you', STARTED, sine())).toBe(true)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service)
    expectTokenBeforeDelete(h)
  })

  it('never reads or copies another owner, and erase and meeting-deleted still delete', async () => {
    const first = make()
    await spoolReady(first)
    const folder = join(audioRoot(), String(STARTED))
    const chunkName = readdirSync(folder).find((name) => name.endsWith('.bin'))
    expect(chunkName).toBeTruthy()
    const chunk = readFileSync(join(folder, chunkName as string))
    const elsewhere = join(dir, 'elsewhere')
    mkdirSync(elsewhere)
    owner = 'owner-b'
    const second = make()
    const h = harness(second)
    await second.sweep({ previousProcess: true })
    await h.service.schedule(STARTED, FILE)
    await h.service.idle()
    expect(h.decodes()).toBe(0)
    expect(h.written).toEqual([])
    expect(readdirSync(elsewhere)).toEqual([])
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (name === 'meeting-audio' || !existsSync(path) || name === 'elsewhere') continue
      expect(readFileSync(path).includes(chunk.subarray(0, 32))).toBe(false)
    }
    await second.purgeForFile(FILE, 'meeting-deleted')
    expect(folders()).toEqual([])
    owner = 'owner-a'
    const third = make()
    expect(await third.begin(STARTED + 4)).toBe(true)
    expect(await third.append(STARTED + 4, 'them', STARTED, sine())).toBe(true)
    await third.finish(STARTED + 4, OTHER)
    await third.purgeAll('erase')
    expect(folders()).toEqual([])
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('does not transcribe a ready spool into a different meeting file', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service, STARTED, OTHER)
    expect(h.decodes()).toBe(0)
    expect(h.written).toEqual([])
    expect(folders()).toEqual([String(STARTED)])
    expect(binNames().length).toBeGreaterThan(0)
  })

  it('writes one token for each channel before either channel is deleted', async () => {
    const first = make()
    expect(await first.begin(STARTED)).toBe(true)
    expect(await first.append(STARTED, 'you', STARTED, sine())).toBe(true)
    expect(await first.append(STARTED, 'them', STARTED, sine())).toBe(true)
    expect(await first.finish(STARTED, FILE)).not.toBeNull()
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service)
    expectTokenBeforeDelete(h)
    const speakers = new Set(h.written.flat().map((line) => line.speaker))
    expect(speakers.has('you')).toBe(true)
    expect(speakers.has('them')).toBe(true)
  })

  it('recovers only the meeting that was scheduled and keeps the other ready spool', async () => {
    const first = make()
    await spoolReady(first, STARTED, FILE)
    await spoolReady(first, STARTED + 1, OTHER)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service, STARTED, FILE)
    expectTokenBeforeDelete(h, STARTED)
    expect(folders()).toEqual([String(STARTED + 1)])
    expect(binNames(STARTED + 1).length).toBeGreaterThan(0)
  })

  it('keeps the audio when the speech model is not ready yet', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    let waits = 0
    const h = harness(second, {
      modelReady: async () => false,
      sleep: async () => {
        waits += 1
        h.dispose()
      }
    })
    await relaunch(second, h.service)
    expect(waits).toBeGreaterThan(0)
    expect(h.decodes()).toBe(0)
    expect(h.written).toEqual([])
    expect(binNames().length).toBeGreaterThan(0)
  })

  it('keeps the chunks when the meeting write fails once', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    let writes = 0
    const h = harness(second, {
      writeLines: async () => {
        writes += 1
        return false
      },
      sleep: async () => h.dispose()
    })
    await relaunch(second, h.service)
    expect(writes).toBe(1)
    expect(h.decodes()).toBeGreaterThan(0)
    expect(binNames().length).toBeGreaterThan(0)
  })

  it('schedules one pass when relaunch asks twice', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await second.sweep({ previousProcess: true })
    await Promise.all([h.service.schedule(STARTED, FILE), h.service.schedule(STARTED, FILE)])
    await h.service.idle()
    expect(h.written).toHaveLength(1)
    expectTokenBeforeDelete(h)
  })

  it('keeps the chunks when every decode throws', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second, {
      transcribe: async () => {
        throw new Error('decode')
      },
      sleep: async () => h.dispose()
    })
    await relaunch(second, h.service)
    expect(h.decodes()).toBeGreaterThan(0)
    expect(h.written).toEqual([])
    expect(binNames().length).toBeGreaterThan(0)
  })

  it('deletes a waiting spool when the setting is off and does not transcribe it', async () => {
    const first = make()
    await spoolReady(first)
    enabled = false
    const second = make()
    const h = harness(second)
    await h.service.schedule(STARTED, FILE)
    await h.service.idle()
    expect(h.decodes()).toBe(0)
    expect(folders()).toEqual([])
  })

  it('recovers a spool stored under the Windows local root', async () => {
    const roaming = join(dir, 'Roaming', 'Metis')
    const local = join(dir, 'Local')
    const root = meetingAudioBase(roaming, 'win32', local)
    expect(root).toBe(join(local, 'Metis'))
    dataRoot = () => root
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service)
    expectTokenBeforeDelete(h)
    expect(existsSync(join(roaming, 'meeting-audio'))).toBe(false)
  })

  it('keeps the chunk files through the launch sweep until the transcript is written', async () => {
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await second.sweep({ previousProcess: true })
    expect(binNames().length).toBeGreaterThan(0)
    await h.service.schedule(STARTED, FILE)
    expect(binNames().length).toBeGreaterThan(0)
    await h.service.idle()
    expectTokenBeforeDelete(h)
  })

  it('recovers a spool when nobody is signed in', async () => {
    owner = null
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service)
    expectTokenBeforeDelete(h)
  })

  it('recovers a spool stored under the macOS userData root', async () => {
    const userData = join(dir, 'userData')
    const root = meetingAudioBase(userData, 'darwin', null)
    expect(root).toBe(userData)
    dataRoot = () => root
    const first = make()
    await spoolReady(first)
    const second = make()
    const h = harness(second)
    await relaunch(second, h.service)
    expectTokenBeforeDelete(h)
  })
})
