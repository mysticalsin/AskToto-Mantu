/**
 * Sealed per-meeting voice embeddings. A file that cannot be decrypted or parsed is copied to a
 * sibling whose name contains "corrupt" and is never replaced or deleted.
 */
import { randomBytes } from 'node:crypto'
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const MEETING_PRINTS_FILE = 'voiceprint-meetings.bin'
export const MEETING_PRINTS_QUARANTINE = 'voiceprint-meetings.bin.corrupt'
export const MEETING_PRINTS_MAX_MEETINGS = 20
export const MEETING_PRINTS_TTL_MS = 14 * 24 * 60 * 60 * 1000

export interface MeetingPrintsDeps {
  path(): string
  seal: { encrypt(text: string): Buffer; decrypt(buf: Buffer): string }
  enabled(): boolean
  now(): number
  warn?(message: string): void
}

interface SessionPrint {
  label: string
  windows: number
  embeddings: Float32Array[]
}

export interface MeetingPrintsStore {
  put(meeting: string, prints: readonly SessionPrint[]): Promise<boolean>
  get(meeting: string): Promise<SessionPrint[] | null>
  consume(meeting: string, label: string): Promise<void>
  relabel(meeting: string, from: string, to: string): Promise<void>
  drop(meeting: string): Promise<void>
  prune(): Promise<void>
  sweep(): Promise<void>
  clear(): Promise<void>
}

interface StoredPrint {
  label: string
  windows: number
  embeddings: string[]
}
interface StoredMeeting {
  meeting: string
  at: number
  prints: StoredPrint[]
}
type ReadState = { malformed: true } | { malformed: false; meetings: StoredMeeting[] }

const encodeVector = (v: Float32Array): string => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')

function decodeVector(text: string): Float32Array {
  const bytes = Buffer.from(text, 'base64')
  const out = new Float32Array(Math.floor(bytes.length / 4))
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4)
  return out
}

function isStoredMeeting(value: unknown): value is StoredMeeting {
  const m = value as StoredMeeting
  return (
    !!m &&
    typeof m.meeting === 'string' &&
    typeof m.at === 'number' &&
    Array.isArray(m.prints) &&
    m.prints.every(
      (p) =>
        !!p &&
        typeof p.label === 'string' &&
        typeof p.windows === 'number' &&
        Array.isArray(p.embeddings) &&
        p.embeddings.every((e) => typeof e === 'string')
    )
  )
}

async function syncFileAndDir(file: string): Promise<void> {
  const handle = await open(file, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  if (process.platform === 'win32') return
  const directory = await open(dirname(file), 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

export function createMeetingPrintsStore(deps: MeetingPrintsDeps): MeetingPrintsStore {
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task, task)
    chain = run.catch(() => undefined)
    return run
  }

  const quarantine = async (bytes: Buffer): Promise<void> => {
    const dest = `${deps.path()}.corrupt`
    const tmp = `${dest}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, bytes, { mode: 0o600 })
    await syncFileAndDir(tmp)
    await rename(tmp, dest)
    await syncFileAndDir(dest)
  }

  const read = async (): Promise<ReadState> => {
    let bytes: Buffer
    try {
      bytes = await readFile(deps.path())
    } catch {
      return { malformed: false, meetings: [] }
    }
    try {
      const parsed = JSON.parse(deps.seal.decrypt(bytes)) as { meetings?: unknown }
      const fresh = deps.now() - MEETING_PRINTS_TTL_MS
      const meetings = Array.isArray(parsed.meetings) ? parsed.meetings.filter(isStoredMeeting).filter((m) => m.at >= fresh) : []
      return { malformed: false, meetings }
    } catch {
      await quarantine(bytes)
      return { malformed: true }
    }
  }

  const write = async (meetings: StoredMeeting[]): Promise<void> => {
    const path = deps.path()
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`
    const bytes = deps.seal.encrypt(JSON.stringify({ version: 1, meetings }))
    await writeFile(tmp, bytes, { mode: 0o600 })
    await syncFileAndDir(tmp)
    await rename(tmp, path)
    await syncFileAndDir(path)
  }

  const remove = async (): Promise<void> => {
    await rm(deps.path(), { force: true })
  }

  return {
    put: (meeting, prints) =>
      serial(async () => {
        const state = await read()
        if (state.malformed) return false
        const kept = prints.filter((p) => p.embeddings.length > 0)
        if (!deps.enabled() || !meeting || kept.length === 0) return false
        try {
          const others = state.meetings.filter((m) => m.meeting !== meeting)
          const entry: StoredMeeting = {
            meeting,
            at: deps.now(),
            prints: kept.map((p) => ({ label: p.label, windows: p.windows, embeddings: p.embeddings.map(encodeVector) }))
          }
          await write([...others, entry].slice(-MEETING_PRINTS_MAX_MEETINGS))
          return true
        } catch (error) {
          deps.warn?.(`meeting prints not saved: ${error instanceof Error ? error.message : String(error)}`)
          return false
        }
      }),
    get: (meeting) =>
      serial(async () => {
        const state = await read()
        if (state.malformed) return null
        if (!deps.enabled()) {
          await remove()
          return null
        }
        const found = state.meetings.find((m) => m.meeting === meeting)
        return found
          ? found.prints.map((p) => ({ label: p.label, windows: p.windows, embeddings: p.embeddings.map(decodeVector) }))
          : null
      }),
    consume: (meeting, label) =>
      serial(async () => {
        const state = await read()
        if (state.malformed) return
        try {
          const next = state.meetings.flatMap((m) => {
            if (m.meeting !== meeting) return [m]
            const prints = m.prints.filter((p) => p.label !== label)
            return prints.length > 0 ? [{ ...m, prints }] : []
          })
          if (next.length === 0) await remove()
          else await write(next)
        } catch (error) {
          deps.warn?.(`meeting prints not updated: ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    relabel: (meeting, from, to) =>
      serial(async () => {
        const state = await read()
        if (state.malformed || !deps.enabled()) return
        let changed = false
        const next = state.meetings.map((m) =>
          m.meeting !== meeting
            ? m
            : {
                ...m,
                prints: m.prints.map((p) => {
                  if (p.label !== from) return p
                  changed = true
                  return { ...p, label: to }
                })
              }
        )
        if (changed) await write(next)
      }),
    drop: (meeting) =>
      serial(async () => {
        const state = await read()
        if (state.malformed) return
        const next = state.meetings.filter((m) => m.meeting !== meeting)
        if (next.length === state.meetings.length) return
        if (next.length === 0) await remove()
        else await write(next)
      }),
    prune: () =>
      serial(async () => {
        const state = await read()
        if (state.malformed) return
        if (!deps.enabled() || state.meetings.length === 0) await remove()
        else await write(state.meetings)
      }),
    sweep: () =>
      serial(async () => {
        if (deps.enabled()) return
        const state = await read()
        if (!state.malformed) await remove()
      }),
    clear: () => serial(() => remove())
  }
}
