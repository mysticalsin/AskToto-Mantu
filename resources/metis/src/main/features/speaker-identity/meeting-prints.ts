/**
 * Voice embeddings kept from recent meetings, so a speaker renamed in Review can still become a saved voice after the
 * live session is gone. A biometric at-rest file, so it is as guarded as the voiceprint store: written only while
 * speaker identification and "save voiceprints" are both on, sealed, capped at 20 meetings, expired after 14 days
 * (checked when read or written and pruned from disk at startup, no timer), dropped with its meeting when that is
 * deleted, and removed by forget-all, the off switch sweep and the data-rights eraser.
 */
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { SpeakerSessionPrint } from '../../speaker-id-types'

export const MEETING_PRINTS_FILE = 'voiceprint-meetings.bin'
export const MEETING_PRINTS_MAX_MEETINGS = 20
export const MEETING_PRINTS_TTL_MS = 14 * 24 * 60 * 60 * 1000

export interface MeetingPrintsDeps {
  /** Absolute path of the sealed file. */
  path(): string
  seal: { encrypt(text: string): Buffer; decrypt(buf: Buffer): string }
  /** True only while speaker identification and saving voiceprints are both on. Asked at every read and write. */
  enabled(): boolean
  now(): number
  warn?(message: string): void
}

export interface MeetingPrintsStore {
  /** Keep what a live session heard, keyed by the saved meeting's file name. False when nothing was written. */
  put(meeting: string, prints: readonly SpeakerSessionPrint[]): Promise<boolean>
  /** The meeting's prints, or null when absent, expired, or while the feature is off (which also removes the file). */
  get(meeting: string): Promise<SpeakerSessionPrint[] | null>
  /** Drop one label of a meeting once it has been used. */
  consume(meeting: string, label: string): Promise<void>
  /** A label of a meeting was renamed in its transcript: keep the stored voice data under the same name. */
  relabel(meeting: string, from: string, to: string): Promise<void>
  /** Forget one meeting (it was deleted). */
  drop(meeting: string): Promise<void>
  /** Remove expired entries from disk, or the whole file while the feature is off. Run once at startup. */
  prune(): Promise<void>
  /** Remove the file if the feature is off right now. Cheap enough to call on every settings read. */
  sweep(): Promise<void>
  /** Remove the file. */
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

export function createMeetingPrintsStore(deps: MeetingPrintsDeps): MeetingPrintsStore {
  // Writers run one after another, so a put and a consume can never interleave their read-modify-write.
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task, task)
    chain = run.catch(() => undefined)
    return run
  }

  const read = async (): Promise<StoredMeeting[]> => {
    let bytes: Buffer
    try {
      bytes = await readFile(deps.path())
    } catch {
      return []
    }
    try {
      const parsed = JSON.parse(deps.seal.decrypt(bytes)) as { meetings?: unknown }
      const fresh = deps.now() - MEETING_PRINTS_TTL_MS
      return Array.isArray(parsed.meetings) ? parsed.meetings.filter(isStoredMeeting).filter((m) => m.at >= fresh) : []
    } catch {
      return [] // unreadable is the same as empty: the next write replaces it
    }
  }

  const write = async (meetings: StoredMeeting[]): Promise<void> => {
    const path = deps.path()
    const tmp = `${path}.tmp`
    await writeFile(tmp, deps.seal.encrypt(JSON.stringify({ version: 1, meetings })), { mode: 0o600 })
    await rename(tmp, path)
  }

  const remove = async (): Promise<void> => {
    await rm(deps.path(), { force: true })
    await rm(`${deps.path()}.tmp`, { force: true })
  }

  return {
    put: (meeting, prints) =>
      serial(async () => {
        const kept = prints.filter((p) => p.embeddings.length > 0)
        if (!deps.enabled() || !meeting || kept.length === 0) return false
        try {
          const others = (await read()).filter((m) => m.meeting !== meeting)
          const entry: StoredMeeting = {
            meeting,
            at: deps.now(),
            prints: kept.map((p) => ({
              label: p.label,
              windows: p.windows,
              embeddings: p.embeddings.map(encodeVector)
            }))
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
        if (!deps.enabled()) {
          await remove().catch(() => undefined)
          return null
        }
        const found = (await read()).find((m) => m.meeting === meeting)
        return found
          ? found.prints.map((p) => ({
              label: p.label,
              windows: p.windows,
              embeddings: p.embeddings.map(decodeVector)
            }))
          : null
      }),
    consume: (meeting, label) =>
      serial(async () => {
        try {
          const meetings = await read()
          const next = meetings.flatMap((m) => {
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
        try {
          let changed = false
          const next = (await read()).map((m) =>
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
          if (changed && deps.enabled()) await write(next)
        } catch (error) {
          deps.warn?.(`meeting prints not updated: ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    drop: (meeting) =>
      serial(async () => {
        try {
          const meetings = await read()
          const next = meetings.filter((m) => m.meeting !== meeting)
          if (next.length === meetings.length) return
          if (next.length === 0) await remove()
          else await write(next)
        } catch (error) {
          deps.warn?.(`meeting prints not updated: ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    prune: () =>
      serial(async () => {
        try {
          if (!deps.enabled()) return await remove()
          const meetings = await read() // expired entries are already filtered out
          if (meetings.length === 0) await remove()
          else await write(meetings)
        } catch (error) {
          deps.warn?.(`meeting prints not pruned: ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    sweep: () => serial(() => (deps.enabled() ? Promise.resolve() : remove()).catch(() => undefined)),
    clear: () => serial(() => remove().catch(() => undefined))
  }
}
