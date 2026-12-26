/**
 * R15: Async Dictation Crash Recovery & 1-Click Re-Transcribe Store.
 *
 * Uses `node:fs/promises` exclusively (zero sync `fs` calls -> FF-05a clean).
 * Layout under `<userData>/dictation-recovery/` (mode 0o700 dir, 0o600 files):
 *  - `.active.json`: atomic active-capture marker written on `beginCapture` and cleared on `completeCapture`.
 *    If found on boot by `quarantineInterruptedOnBoot()`, it is promoted to `<id>.clip.json` with
 *    `status: 'interrupted'` so interrupted audio is never silently lost.
 *  - `<id>.clip.json` + `<id>.wav`: retained clips (capped to max 5 clips, 24h TTL) for crash recovery
 *    and 1-click re-transcribe with a different engine or language.
 */
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const MAX_RECOVERY_CLIPS = 5
export const CLIP_RECOVERY_TTL_MS = 24 * 60 * 60 * 1000

const ACTIVE_MARKER = '.active.json'
const CLIP_META_SUFFIX = '.clip.json'
const SAFE_CLIP_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/

export type RecoverableClipStatus = 'interrupted' | 'completed'

export interface ClipCaptureMeta {
  readonly language?: string
  readonly engine?: string
  readonly appName?: string
  readonly sampleRate?: number
  readonly durationMs?: number
}

export interface RecoverableClip {
  readonly id: string
  readonly status: RecoverableClipStatus
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly language: string
  readonly engine: string
  readonly appName: string
  readonly sampleRate: number
  readonly durationMs: number
  readonly hasAudio: boolean
  readonly lastTranscript?: string
}

export interface ClipRecoveryStoreOptions {
  readonly rootDir: string | (() => string)
  readonly enabled?: () => boolean
  readonly now?: () => number
  readonly maxClips?: number
  readonly ttlMs?: number
}

export interface RetranscribeClipOptions {
  readonly engine?: string
  readonly language?: string
  readonly transcribeFn: (
    audio: Uint8Array,
    opts: { readonly engine: string; readonly language: string; readonly sampleRate: number }
  ) => Promise<string>
}

export interface RetranscribeClipResult {
  readonly ok: boolean
  readonly clipId: string
  readonly text?: string
  readonly engine?: string
  readonly language?: string
  readonly reason?: 'disabled' | 'invalid_id' | 'not_found' | 'no_audio' | 'transcribe_failed'
}

function isValidClipId(id: string): boolean {
  return SAFE_CLIP_ID_RE.test(id)
}

async function atomicWriteFile(filePath: string, data: string | Uint8Array): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(tmpPath, data, { mode: 0o600 })
  await chmod(tmpPath, 0o600).catch(() => undefined)
  await rename(tmpPath, filePath)
}

async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }
}

function parseClipRecord(raw: string): RecoverableClip | null {
  try {
    const parsed = JSON.parse(raw) as Partial<RecoverableClip>
    if (!parsed || typeof parsed.id !== 'string' || !isValidClipId(parsed.id)) return null
    if (typeof parsed.createdAtMs !== 'number' || !Number.isFinite(parsed.createdAtMs)) return null
    const status: RecoverableClipStatus = parsed.status === 'interrupted' ? 'interrupted' : 'completed'
    return {
      id: parsed.id,
      status,
      createdAtMs: parsed.createdAtMs,
      updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : parsed.createdAtMs,
      language: typeof parsed.language === 'string' && parsed.language ? parsed.language : 'auto',
      engine: typeof parsed.engine === 'string' && parsed.engine ? parsed.engine : 'default',
      appName: typeof parsed.appName === 'string' ? parsed.appName.slice(0, 80) : '',
      sampleRate: typeof parsed.sampleRate === 'number' && parsed.sampleRate > 0 ? parsed.sampleRate : 16_000,
      durationMs: typeof parsed.durationMs === 'number' && parsed.durationMs >= 0 ? parsed.durationMs : 0,
      hasAudio: Boolean(parsed.hasAudio),
      ...(typeof parsed.lastTranscript === 'string' ? { lastTranscript: parsed.lastTranscript } : {})
    }
  } catch {
    return null
  }
}

export class ClipRecoveryStore {
  readonly #rootDir: () => string
  readonly #enabled: () => boolean
  readonly #now: () => number
  readonly #maxClips: number
  readonly #ttlMs: number

  constructor(options: ClipRecoveryStoreOptions) {
    this.#rootDir = typeof options.rootDir === 'function' ? options.rootDir : () => options.rootDir as string
    this.#enabled = options.enabled ?? (() => true)
    this.#now = options.now ?? (() => Date.now())
    this.#maxClips = Math.max(1, options.maxClips ?? MAX_RECOVERY_CLIPS)
    this.#ttlMs = Math.max(1_000, options.ttlMs ?? CLIP_RECOVERY_TTL_MS)
  }

  async beginCapture(
    id: string,
    meta: ClipCaptureMeta = {},
    audioBuffer?: Uint8Array
  ): Promise<{ ok: boolean; reason?: 'disabled' | 'invalid_id' }> {
    if (!this.#enabled()) return { ok: false, reason: 'disabled' }
    if (!isValidClipId(id)) return { ok: false, reason: 'invalid_id' }

    const dir = await this.#ensureDir()
    const ts = this.#now()
    let hasAudio = false

    if (audioBuffer && audioBuffer.byteLength > 0) {
      await atomicWriteFile(this.#audioPath(dir, id), audioBuffer)
      hasAudio = true
    }

    const active: RecoverableClip = {
      id,
      status: 'interrupted',
      createdAtMs: ts,
      updatedAtMs: ts,
      language: meta.language?.trim() || 'auto',
      engine: meta.engine?.trim() || 'default',
      appName: (meta.appName ?? '').slice(0, 80),
      sampleRate: meta.sampleRate && meta.sampleRate > 0 ? meta.sampleRate : 16_000,
      durationMs: meta.durationMs && meta.durationMs >= 0 ? meta.durationMs : 0,
      hasAudio
    }

    await atomicWriteFile(join(dir, ACTIVE_MARKER), JSON.stringify(active))
    await this.#prune(dir)
    return { ok: true }
  }

  async completeCapture(
    id: string,
    details: { readonly transcript?: string; readonly durationMs?: number; readonly audioBuffer?: Uint8Array } = {}
  ): Promise<{ ok: boolean; reason?: 'disabled' | 'invalid_id' }> {
    if (!this.#enabled()) return { ok: false, reason: 'disabled' }
    if (!isValidClipId(id)) return { ok: false, reason: 'invalid_id' }

    const dir = await this.#ensureDir()
    const activePath = join(dir, ACTIVE_MARKER)
    const existingActive = await this.#readJsonClip(activePath)
    const ts = this.#now()

    let hasAudio = existingActive?.id === id ? existingActive.hasAudio : false
    if (details.audioBuffer && details.audioBuffer.byteLength > 0) {
      await atomicWriteFile(this.#audioPath(dir, id), details.audioBuffer)
      hasAudio = true
    }

    const completed: RecoverableClip = {
      id,
      status: 'completed',
      createdAtMs: existingActive?.id === id ? existingActive.createdAtMs : ts,
      updatedAtMs: ts,
      language: existingActive?.id === id ? existingActive.language : 'auto',
      engine: existingActive?.id === id ? existingActive.engine : 'default',
      appName: existingActive?.id === id ? existingActive.appName : '',
      sampleRate: existingActive?.id === id ? existingActive.sampleRate : 16_000,
      durationMs: details.durationMs ?? (existingActive?.id === id ? existingActive.durationMs : 0),
      hasAudio,
      ...(typeof details.transcript === 'string' ? { lastTranscript: details.transcript } : {})
    }

    await atomicWriteFile(this.#metaPath(dir, id), JSON.stringify(completed))
    if (!existingActive || existingActive.id === id) {
      await unlinkIfExists(activePath)
    }
    await this.#prune(dir)
    return { ok: true }
  }

  async quarantineInterruptedOnBoot(): Promise<RecoverableClip[]> {
    if (!this.#enabled()) return []
    const dir = await this.#ensureDir()
    const activePath = join(dir, ACTIVE_MARKER)
    const orphaned = await this.#readJsonClip(activePath)

    if (orphaned) {
      const quarantined: RecoverableClip = {
        ...orphaned,
        status: 'interrupted',
        updatedAtMs: this.#now()
      }
      await atomicWriteFile(this.#metaPath(dir, orphaned.id), JSON.stringify(quarantined))
      await unlinkIfExists(activePath)
    }

    return this.#prune(dir)
  }

  async listRecoverableClips(): Promise<RecoverableClip[]> {
    if (!this.#enabled()) return []
    const dir = await this.#ensureDir()
    return this.#prune(dir)
  }

  async dismissClip(id: string): Promise<boolean> {
    if (!isValidClipId(id)) return false
    const dir = this.#rootDir()
    await unlinkIfExists(this.#metaPath(dir, id))
    await unlinkIfExists(this.#audioPath(dir, id))
    return true
  }

  async retranscribeClip(id: string, options: RetranscribeClipOptions): Promise<RetranscribeClipResult> {
    if (!this.#enabled()) return { ok: false, clipId: id, reason: 'disabled' }
    if (!isValidClipId(id)) return { ok: false, clipId: id, reason: 'invalid_id' }

    const dir = this.#rootDir()
    const clip = await this.#readJsonClip(this.#metaPath(dir, id))
    if (!clip) return { ok: false, clipId: id, reason: 'not_found' }

    let audio: Uint8Array
    try {
      audio = await readFile(this.#audioPath(dir, id))
    } catch {
      return { ok: false, clipId: id, reason: 'no_audio' }
    }
    if (audio.byteLength === 0) return { ok: false, clipId: id, reason: 'no_audio' }

    const engine = options.engine?.trim() || clip.engine
    const language = options.language?.trim() || clip.language

    let text: string
    try {
      text = await options.transcribeFn(audio, { engine, language, sampleRate: clip.sampleRate })
    } catch {
      return { ok: false, clipId: id, reason: 'transcribe_failed' }
    }

    const updated: RecoverableClip = {
      ...clip,
      status: 'completed',
      engine,
      language,
      updatedAtMs: this.#now(),
      lastTranscript: text
    }
    await atomicWriteFile(this.#metaPath(dir, id), JSON.stringify(updated))

    return { ok: true, clipId: id, text, engine, language }
  }

  #metaPath(dir: string, id: string): string {
    return join(dir, `${id}${CLIP_META_SUFFIX}`)
  }

  #audioPath(dir: string, id: string): string {
    return join(dir, `${id}.wav`)
  }

  async #ensureDir(): Promise<string> {
    const dir = this.#rootDir()
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  async #readJsonClip(filePath: string): Promise<RecoverableClip | null> {
    try {
      const raw = await readFile(filePath, 'utf8')
      return parseClipRecord(raw)
    } catch {
      return null
    }
  }

  async #prune(dir: string): Promise<RecoverableClip[]> {
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      return []
    }

    const now = this.#now()
    const clips: RecoverableClip[] = []
    const expiredIds = new Set<string>()

    for (const name of entries) {
      if (!name.endsWith(CLIP_META_SUFFIX)) continue
      const clip = await this.#readJsonClip(join(dir, name))
      if (!clip) {
        await unlinkIfExists(join(dir, name))
        continue
      }
      if (now - clip.createdAtMs > this.#ttlMs) {
        expiredIds.add(clip.id)
      } else {
        clips.push(clip)
      }
    }

    clips.sort((a, b) => b.createdAtMs - a.createdAtMs)
    const kept = clips.slice(0, this.#maxClips)
    for (const dropped of clips.slice(this.#maxClips)) {
      expiredIds.add(dropped.id)
    }

    for (const id of expiredIds) {
      await unlinkIfExists(this.#metaPath(dir, id))
      await unlinkIfExists(this.#audioPath(dir, id))
    }

    return kept
  }
}
