import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  MEETING_AUDIO_BUDGET_BYTES,
  MEETING_AUDIO_MAX_AGE_MS,
  MEETING_AUDIO_SAMPLE_RATE,
  type MeetingAudioSpeaker
} from '@shared/meeting-audio'
import type {
  ContentKeyUnwrapResult,
  ContentKeyWrapResult,
  WrappedKeyFileReadResult,
  WrappedKeyFileWriteResult
} from '../../infra/security/content-key-wrap'

/**
 * Temporary meeting audio (owner decision, Settings > Privacy): per channel, 16 kHz mono 16-bit PCM spooled to
 * encrypted chunk files while Listen runs, used once by the careful pass after Stop, then deleted.
 *
 * Layout, under `<userData>/meeting-audio/<startedAt>/` (never the meetings folder, never synced, never exported):
 *   key.v1          the wrapped content key (same custody as the live meeting journal), outside any chunk;
 *   manifest.json   metadata only (owner digest, state, counts, the saved file's digest): no audio, no text, no title;
 *   <you|them>-NNNNNNNN.bin   iv(12) | gcm tag(16) | ciphertext(start ms as float64 LE | int16 PCM). The meeting, the
 *                   channel and the sequence number are authenticated data, so a chunk cannot be moved or replayed.
 *
 * Invariants: capture never waits on or fails because of the spool (every method resolves, none throws); no spool at
 * all when the setting is off; the spool of a signed-out or different owner is never read or written; total disk use is
 * bounded (the spool stops and the manifest says so); a spool never outlives MEETING_AUDIO_MAX_AGE_MS.
 */

export type SpoolPurgeReason =
  | 'pass-complete'
  | 'meeting-deleted'
  | 'meeting-discarded'
  | 'owner-change'
  | 'erase'
  | 'expired'
  | 'orphan'
  | 'setting-off'
  | 'unreadable'

export type MeetingAudioAudit =
  | { phase: 'spool-started' }
  | { phase: 'spooled'; chunks: number; bytes: number; limited: boolean }
  | { phase: 'spool-stopped'; reason: 'storage-limit' | 'write-failed' }
  | { phase: 'purged'; reason: SpoolPurgeReason; files: number }

export interface SpoolKeyCustody {
  generate(): Buffer
  wrap(key: Buffer): ContentKeyWrapResult
  unwrap(wrapped: string): ContentKeyUnwrapResult
  writeFile(path: string, wrapped: string): Promise<WrappedKeyFileWriteResult>
  readFile(path: string): Promise<WrappedKeyFileReadResult>
}

export interface MeetingAudioSpoolDeps {
  userDataPath(): string
  /** The Settings switch, resolved on every use. False also covers unreadable settings. */
  enabled(): boolean
  /** False when nothing could use the audio (the speech model is missing): no spool then. Optional. */
  canImprove?(): Promise<boolean>
  /** The signed-in owner's key now (`null` while signed out). A spool belongs to the owner who started it. */
  currentOwnerKey(): string | null
  keys: SpoolKeyCustody
  audit(record: MeetingAudioAudit): void
  now?(): number
  budgetBytes?: number
  maxAgeMs?: number
  /** A live session with no chunk for this long is an orphan (default 10 minutes). */
  idleMs?: number
}

export interface SpoolSlab {
  /** Wall-clock time of the first sample. */
  startMs: number
  pcm: Float32Array
}

export interface SpoolInfo {
  /** Samples per channel and whether the spool stopped early. */
  samples: Record<MeetingAudioSpeaker, number>
  limited: boolean
}

export interface MeetingAudioSpool {
  /** True when this meeting will be spooled. Idempotent per meeting. */
  begin(startedAt: number): Promise<boolean>
  /** `keep: false` tells the sender to stop sending for this meeting. */
  append(startedAt: number, speaker: MeetingAudioSpeaker, startMs: number, pcm: Int16Array): Promise<boolean>
  /** The meeting was saved as `file` (a basename): the spool is now closed and waits for the careful pass. */
  finish(startedAt: number, file: string): Promise<SpoolInfo | null>
  info(startedAt: number): Promise<SpoolInfo | null>
  /** One channel's audio as contiguous slabs (a pause or a gap starts a new one), each of about `slabSamples`. */
  read(startedAt: number, speaker: MeetingAudioSpeaker, slabSamples: number): AsyncGenerator<SpoolSlab>
  purge(startedAt: number, reason: SpoolPurgeReason): Promise<void>
  purgeForFile(file: string, reason: SpoolPurgeReason): Promise<void>
  purgeOwnedBy(ownerKey: string, reason: SpoolPurgeReason): Promise<void>
  purgeAll(reason: SpoolPurgeReason): Promise<void>
  /**
   * Removes every spool older than the maximum age and every spool still "recording" with no session. At launch
   * (`previousProcess`) it also removes spools a previous process had closed: no job exists to use them.
   */
  sweep(options?: { previousProcess?: boolean }): Promise<number>
  /** Meetings whose spool is closed and waiting (launch: the pass is not resumed, the sweep removes them). */
  activeMeetings(): number[]
  /** The Settings switch (and consent) right now, so a running pass can stop the moment it is revoked. */
  enabled(): boolean
}

interface Manifest {
  v: 1
  startedAt: number
  createdAt: number
  /** Digest of the owner key, so a later owner never reads it. */
  owner: string
  state: 'recording' | 'ready'
  /** Digest of the saved meeting's basename, set at finish; used to purge on Delete meeting. */
  file?: string
  limited?: boolean
  chunks?: Record<MeetingAudioSpeaker, number>
  /** HMAC of every field above with the per-install secret: a manifest edited or copied from elsewhere is rejected. */
  mac: string
}

interface Session {
  dir: string
  key: Buffer
  owner: string
  seq: Record<MeetingAudioSpeaker, number>
  samples: Record<MeetingAudioSpeaker, number>
  bytes: number
  /** What this meeting may still write: the budget minus what other spools already hold when it began. */
  allowance: number
  limited: boolean
  /** When the last chunk arrived (or the session began): a session that stops appending without a save is an orphan. */
  lastAppendAt: number
  queue: Promise<unknown>
}

const ROOT = 'meeting-audio'
const KEY_FILE = 'key.v1'
const MANIFEST = 'manifest.json'
const SALT_FILE = '.salt'
const CHUNK_NAME = /^(you|them)-(\d{8})\.bin$/
const IV_BYTES = 12
const TAG_BYTES = 16
/** A gap longer than this between two chunks (a pause, a device change) starts a new slab. */
const GAP_MS = 1_500
const MAX_CHUNKS_PER_CHANNEL = 99_999_999

const aad = (startedAt: number, speaker: string, seq: number): Buffer => Buffer.from(`${startedAt}|${speaker}|${seq}`)
const chunkName = (speaker: string, seq: number): string => `${speaker}-${String(seq).padStart(8, '0')}.bin`

export function createMeetingAudioSpool(deps: MeetingAudioSpoolDeps): MeetingAudioSpool {
  const now = deps.now ?? Date.now
  const budget = deps.budgetBytes ?? MEETING_AUDIO_BUDGET_BYTES
  const maxAge = deps.maxAgeMs ?? MEETING_AUDIO_MAX_AGE_MS
  const idleMs = deps.idleMs ?? 10 * 60 * 1000
  const sessions = new Map<number, Session>()
  const rootPath = (): string => join(deps.userDataPath(), ROOT)
  const dirOf = (startedAt: number): string => join(rootPath(), String(startedAt))
  // Manifest digests are keyed (HMAC) with a per-install secret kept beside the spools, so a digest of an owner key or a
  // file name cannot be guessed from outside. Erasing the folder erases the secret; a new one is made on next use.
  let salt: Promise<Buffer> | null = null
  const getSalt = (): Promise<Buffer> =>
    (salt ??= (async () => {
      const path = join(rootPath(), SALT_FILE)
      try {
        const existing = await readFile(path)
        if (existing.length === 32) return existing
      } catch {
        /* none yet */
      }
      const fresh = randomBytes(32)
      await mkdir(rootPath(), { recursive: true, mode: 0o700 })
      await writeFile(path, fresh, { mode: 0o600 })
      return fresh
    })().catch(() => {
      salt = null
      return randomBytes(32)
    }))
  const digest = async (value: string): Promise<string> =>
    createHmac('sha256', await getSalt())
      .update(value)
      .digest('hex')
      .slice(0, 32)
  const ownerDigest = async (): Promise<string> => digest(deps.currentOwnerKey() ?? 'local')
  const audit = (record: MeetingAudioAudit): void => {
    try {
      deps.audit(record)
    } catch {
      /* audit is best effort */
    }
  }

  // The manifest carries a MAC over all of its fields (same per-install secret, own domain prefix): editing it, dropping
  // the MAC or copying one spool's manifest into another folder makes it unreadable, and an unreadable spool is swept.
  const macOf = async (m: Omit<Manifest, 'mac'>): Promise<string> =>
    createHmac('sha256', await getSalt())
      .update(
        'meeting-audio-manifest.v1|' +
          JSON.stringify([
            m.v,
            m.startedAt,
            m.createdAt,
            m.owner,
            m.state,
            m.file ?? null,
            m.limited ?? null,
            m.chunks?.you ?? null,
            m.chunks?.them ?? null
          ])
      )
      .digest('hex')

  async function readManifest(dir: string): Promise<Manifest | null> {
    try {
      const parsed = JSON.parse(await readFile(join(dir, MANIFEST), 'utf8')) as Partial<Manifest>
      if (parsed.v !== 1 || typeof parsed.startedAt !== 'number' || typeof parsed.createdAt !== 'number') return null
      if (typeof parsed.owner !== 'string' || (parsed.state !== 'recording' && parsed.state !== 'ready')) return null
      if (typeof parsed.mac !== 'string' || String(parsed.startedAt) !== basename(dir)) return null
      const { mac, ...fields } = parsed as Manifest
      const expected = Buffer.from(await macOf(fields), 'utf8')
      const given = Buffer.from(mac, 'utf8')
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
      return parsed as Manifest
    } catch {
      return null
    }
  }

  const writeManifest = async (dir: string, manifest: Omit<Manifest, 'mac'>): Promise<void> =>
    writeFile(join(dir, MANIFEST), JSON.stringify({ ...manifest, mac: await macOf(manifest) }), { mode: 0o600 })

  /** Removes one spool directory: its regular files, then the directory. Never follows a link, never leaves its root. */
  async function removeDir(name: string): Promise<number> {
    if (!/^\d{1,16}$/.test(name)) return 0
    const dir = join(rootPath(), name)
    let removed = 0
    try {
      const entry = await lstat(dir)
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        await unlink(dir).catch(() => undefined)
        return 0
      }
      for (const file of await readdir(dir)) {
        const target = join(dir, file)
        const st = await lstat(target)
        if (st.isDirectory() && !st.isSymbolicLink()) continue // never expected; left for the root removal to refuse
        await unlink(target)
        removed++
      }
      await rmdir(dir)
    } catch {
      /* ENOENT is the normal case; anything else is retried by the next sweep */
    }
    return removed
  }

  async function dirBytes(name: string): Promise<number> {
    let total = 0
    try {
      for (const file of await readdir(join(rootPath(), name))) {
        total += (await stat(join(rootPath(), name, file))).size
      }
    } catch {
      /* gone */
    }
    return total
  }

  async function totalBytes(): Promise<number> {
    let total = 0
    try {
      for (const name of await readdir(rootPath())) if (/^\d{1,16}$/.test(name)) total += await dirBytes(name)
    } catch {
      /* no root yet */
    }
    return total
  }

  async function purge(startedAt: number, reason: SpoolPurgeReason): Promise<void> {
    const session = sessions.get(startedAt)
    if (session) {
      session.key.fill(0)
      sessions.delete(startedAt)
      await session.queue.catch(() => undefined)
    }
    const files = await removeDir(String(startedAt))
    if (files > 0 || session) audit({ phase: 'purged', reason, files })
  }

  async function listManifests(): Promise<Array<{ name: string; manifest: Manifest | null }>> {
    const out: Array<{ name: string; manifest: Manifest | null }> = []
    let names: string[] = []
    try {
      names = await readdir(rootPath())
    } catch {
      return out
    }
    for (const name of names) {
      if (!/^\d{1,16}$/.test(name)) continue
      out.push({ name, manifest: await readManifest(join(rootPath(), name)) })
    }
    return out
  }

  async function unwrapKey(dir: string): Promise<Buffer | null> {
    const stored = await deps.keys.readFile(join(dir, KEY_FILE))
    if (!stored.ok) return null
    const key = deps.keys.unwrap(stored.wrapped)
    return key.ok ? key.key : null
  }

  async function chunkList(dir: string, speaker: MeetingAudioSpeaker): Promise<Array<{ name: string; seq: number }>> {
    const out: Array<{ name: string; seq: number }> = []
    for (const name of await readdir(dir)) {
      const m = CHUNK_NAME.exec(name)
      if (m && m[1] === speaker) out.push({ name, seq: Number(m[2]) })
    }
    return out.sort((a, b) => a.seq - b.seq)
  }

  return {
    async begin(startedAt) {
      try {
        if (!deps.enabled() || !Number.isInteger(startedAt) || startedAt <= 0) return false
        if (deps.canImprove && !sessions.has(startedAt) && !(await deps.canImprove())) return false
        const existing = sessions.get(startedAt)
        if (existing) return existing.owner === (await ownerDigest()) && !existing.limited
        const held = await totalBytes()
        if (held >= budget) {
          audit({ phase: 'spool-stopped', reason: 'storage-limit' })
          return false
        }
        const dir = dirOf(startedAt)
        // A meeting that already has a spool (resumed after it was saved) is never re-keyed or appended to.
        if (await readManifest(dir)) return false
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const key = deps.keys.generate()
        const wrapped = deps.keys.wrap(key)
        if (!wrapped.ok || !(await deps.keys.writeFile(join(dir, KEY_FILE), wrapped.wrapped)).ok) {
          key.fill(0)
          await removeDir(String(startedAt))
          return false
        }
        const owner = await ownerDigest()
        await writeManifest(dir, { v: 1, startedAt, createdAt: now(), owner, state: 'recording' })
        sessions.set(startedAt, {
          dir,
          key,
          owner,
          seq: { you: 0, them: 0 },
          samples: { you: 0, them: 0 },
          bytes: 0,
          allowance: budget - held,
          limited: false,
          lastAppendAt: now(),
          queue: Promise.resolve()
        })
        audit({ phase: 'spool-started' })
        return true
      } catch {
        await removeDir(String(startedAt))
        return false
      }
    },

    async append(startedAt, speaker, startMs, pcm) {
      const session = sessions.get(startedAt)
      if (!session || session.limited) return false
      if (!deps.enabled()) {
        await purge(startedAt, 'setting-off')
        return false
      }
      if (session.owner !== (await ownerDigest())) {
        await purge(startedAt, 'owner-change')
        return false
      }
      session.lastAppendAt = now()
      const seq = session.seq[speaker]++
      if (seq >= MAX_CHUNKS_PER_CHANNEL) return false
      const plain = Buffer.alloc(8 + pcm.length * 2)
      plain.writeDoubleLE(startMs, 0)
      Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(plain, 8)
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', session.key, iv)
      cipher.setAAD(aad(startedAt, speaker, seq))
      const body = Buffer.concat([cipher.update(plain), cipher.final()])
      const file = Buffer.concat([iv, cipher.getAuthTag(), body])
      const written = session.queue.then(async () => {
        if (session.limited) return false
        if (session.bytes + file.length > session.allowance) {
          session.limited = true
          audit({ phase: 'spool-stopped', reason: 'storage-limit' })
          return false
        }
        try {
          await writeFile(join(session.dir, chunkName(speaker, seq)), file, { flag: 'wx', mode: 0o600 })
          session.bytes += file.length
          session.samples[speaker] += pcm.length
          return true
        } catch {
          session.limited = true
          audit({ phase: 'spool-stopped', reason: 'write-failed' })
          return false
        }
      })
      session.queue = written
      return written
    },

    async finish(startedAt, file) {
      try {
        const session = sessions.get(startedAt)
        if (!session) return null
        await session.queue.catch(() => undefined)
        sessions.delete(startedAt)
        session.key.fill(0)
        const info: SpoolInfo = { samples: session.samples, limited: session.limited }
        if (info.samples.you + info.samples.them === 0) {
          await removeDir(String(startedAt))
          return null
        }
        await writeManifest(session.dir, {
          v: 1,
          startedAt,
          createdAt: (await readManifest(session.dir))?.createdAt ?? now(),
          owner: session.owner,
          state: 'ready',
          file: await digest(file),
          limited: session.limited,
          chunks: { you: session.seq.you, them: session.seq.them }
        })
        audit({
          phase: 'spooled',
          chunks: session.seq.you + session.seq.them,
          bytes: session.bytes,
          limited: session.limited
        })
        return info
      } catch {
        await removeDir(String(startedAt))
        return null
      }
    },

    async info(startedAt) {
      try {
        if (!deps.enabled()) {
          await purge(startedAt, 'setting-off') // turning the setting off deletes audio that is waiting and stops a pass
          return null
        }
        const dir = dirOf(startedAt)
        const manifest = await readManifest(dir)
        if (!manifest || manifest.state !== 'ready' || manifest.owner !== (await ownerDigest())) return null
        const samples: Record<MeetingAudioSpeaker, number> = { you: 0, them: 0 }
        for (const name of await readdir(dir)) {
          const m = CHUNK_NAME.exec(name)
          if (m)
            samples[m[1] as MeetingAudioSpeaker] +=
              Math.max(0, (await stat(join(dir, name))).size - IV_BYTES - TAG_BYTES - 8) / 2
        }
        return { samples, limited: manifest.limited === true }
      } catch {
        return null
      }
    },

    async *read(startedAt, speaker, slabSamples) {
      if (!deps.enabled()) {
        await purge(startedAt, 'setting-off')
        return
      }
      const dir = dirOf(startedAt)
      const manifest = await readManifest(dir)
      if (!manifest || manifest.state !== 'ready' || manifest.owner !== (await ownerDigest())) return
      const key = await unwrapKey(dir)
      if (!key) return
      try {
        let parts: Float32Array[] = []
        let slabStart = 0
        let have = 0
        let endMs = 0
        const flush = (): SpoolSlab => {
          const pcm = new Float32Array(have)
          let at = 0
          for (const part of parts) {
            pcm.set(part, at)
            at += part.length
          }
          const slab = { startMs: slabStart, pcm }
          parts = []
          have = 0
          return slab
        }
        for (const { name, seq } of await chunkList(dir, speaker)) {
          if (!deps.enabled()) throw new Error('meeting audio turned off') // stops the pass; the next info() purges
          const raw = await readFile(join(dir, name))
          if (raw.length < IV_BYTES + TAG_BYTES + 8) continue
          const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES))
          decipher.setAAD(aad(startedAt, speaker, seq))
          decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
          let plain: Buffer
          try {
            plain = Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()])
          } catch {
            continue // a damaged or moved chunk is skipped, never trusted
          }
          const startMs = plain.readDoubleLE(0)
          const count = (plain.length - 8) >> 1
          const pcm = new Float32Array(count)
          for (let i = 0; i < count; i++) pcm[i] = plain.readInt16LE(8 + i * 2) / 32768
          const gap = Math.abs(startMs - endMs) > GAP_MS
          if (have > 0 && (gap || have >= slabSamples)) yield flush()
          if (have === 0) slabStart = startMs
          parts.push(pcm)
          have += count
          endMs = startMs + Math.round((count / MEETING_AUDIO_SAMPLE_RATE) * 1000)
        }
        if (have > 0) yield flush()
      } finally {
        key.fill(0)
      }
    },

    purge,

    async purgeForFile(file, reason) {
      const wanted = await digest(file)
      for (const { name, manifest } of await listManifests()) {
        if (manifest?.file === wanted) await purge(Number(name), reason)
      }
    },

    async purgeOwnedBy(ownerKey, reason) {
      const wanted = await digest(ownerKey)
      for (const { name, manifest } of await listManifests()) {
        if (manifest?.owner === wanted) await purge(Number(name), reason)
      }
    },

    async purgeAll(reason) {
      for (const startedAt of [...sessions.keys()]) await purge(startedAt, reason)
      for (const { name } of await listManifests()) await purge(Number(name), reason)
    },

    async sweep(options) {
      let removed = 0
      const off = !deps.enabled()
      for (const { name, manifest } of await listManifests()) {
        const startedAt = Number(name)
        if (off) {
          await purge(startedAt, 'setting-off')
          removed++
          continue
        }
        const live = sessions.get(startedAt)
        const expired = !manifest || now() - manifest.createdAt > maxAge
        // A live session that stopped sending chunks without a save or a Disregard (a reload, a crash, an empty meeting).
        const idle = !!live && now() - live.lastAppendAt > idleMs
        // A spool still "recording" with no session belongs to a process that no longer exists (a crash or a quit).
        const orphan = !!manifest && !live && (manifest.state === 'recording' || options?.previousProcess === true)
        if (live && !expired && !idle) continue
        if (expired || orphan || idle) {
          await purge(startedAt, !manifest ? 'unreadable' : expired ? 'expired' : 'orphan')
          removed++
        }
      }
      return removed
    },

    enabled: () => deps.enabled(),

    activeMeetings: () =>
      [...sessions].filter(([, session]) => now() - session.lastAppendAt <= idleMs).map(([id]) => id)
  }
}
