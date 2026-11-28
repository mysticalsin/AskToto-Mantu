/**
 * The pinned sherpa CAM++ speaker model (same file as scripts/fetch-speaker-model.mjs).
 * Packaging puts it in resources/models/speaker/embedding.onnx. A dev or unpacked install that does
 * not have that file downloads the same bytes into userData. Mac and Windows share this one file.
 * A checksum mismatch is never used and never installed.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const SPEAKER_MODEL_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
export const SPEAKER_MODEL_SHA256 = '357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b'
/** Manifest size. A larger body is refused before it is hashed, so a bad response cannot fill memory. */
export const SPEAKER_MODEL_BYTES = 29_596_978
const MAX_SPEAKER_MODEL_BYTES = 40 * 1024 * 1024

const SPEAKER_PREPARE_RETRY_MS = 30_000

/** A checksum miss stays wrong until the pinned file changes. Other failures can be tried again. */
export function speakerPrepareRetryAt(error: unknown, now = Date.now()): number {
  if (error instanceof SpeakerModelChecksumError) return Number.POSITIVE_INFINITY
  return now + SPEAKER_PREPARE_RETRY_MS
}

export class SpeakerModelChecksumError extends Error {
  readonly code = 'SPEAKER_MODEL_CHECKSUM'
  readonly actual: string
  constructor(actual: string) {
    super(`Speaker model checksum mismatch: expected ${SPEAKER_MODEL_SHA256}, got ${actual}`)
    this.name = 'SpeakerModelChecksumError'
    this.actual = actual
  }
}

export interface SpeakerModelLocations {
  /** Packaged or repo resources/models/speaker/embedding.onnx. Checked first. */
  bundled: string
  /** userData/models/speaker/embedding.onnx. Used only when the bundled file is absent or mismatched. */
  userData: string
}

export interface SpeakerModelFetch {
  (
    input: string,
    init?: { redirect?: 'follow' }
  ): Promise<{
    ok: boolean
    status: number
    headers: { get(name: string): string | null }
    arrayBuffer(): Promise<ArrayBuffer>
  }>
}

interface PinCacheEntry {
  size: number
  mtimeMs: number
  ok: boolean
}

const pinCache = new Map<string, PinCacheEntry>()
const downloads = new Map<string, Promise<string>>()

export function resetSpeakerModelEnsureState(): void {
  pinCache.clear()
  downloads.clear()
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** True only when the file is present and its bytes match the pinned CAM++ checksum. */
export function fileMatchesSpeakerPin(path: string): boolean {
  if (!path || !existsSync(path)) return false
  let size = 0
  let mtimeMs = 0
  try {
    const st = statSync(path)
    if (!st.isFile()) return false
    size = st.size
    mtimeMs = st.mtimeMs
  } catch {
    return false
  }
  const hit = pinCache.get(path)
  if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.ok
  let ok = false
  try {
    ok = sha256(readFileSync(path)) === SPEAKER_MODEL_SHA256
  } catch {
    ok = false
  }
  pinCache.set(path, { size, mtimeMs, ok })
  return ok
}

/** Bundled path when its checksum matches, otherwise the userData copy when that checksum matches. */
export function resolveVerifiedSpeakerModel(
  locations: SpeakerModelLocations,
  verify: (path: string) => boolean = fileMatchesSpeakerPin
): string | null {
  if (verify(locations.bundled)) return locations.bundled
  if (verify(locations.userData)) return locations.userData
  return null
}

function removeQuiet(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    /* nothing was written */
  }
}

async function installPinnedSpeakerModel(dest: string, fetchImpl: SpeakerModelFetch): Promise<string> {
  const res = await fetchImpl(SPEAKER_MODEL_URL, { redirect: 'follow' })
  if (!res.ok) throw new Error(`Speaker model download failed: HTTP ${res.status}`)
  const advertised = Number(res.headers.get('content-length'))
  if (Number.isFinite(advertised) && advertised > MAX_SPEAKER_MODEL_BYTES) {
    throw new SpeakerModelChecksumError(`length ${advertised}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_SPEAKER_MODEL_BYTES) throw new SpeakerModelChecksumError(`length ${buf.length}`)
  const digest = sha256(buf)
  if (digest !== SPEAKER_MODEL_SHA256) throw new SpeakerModelChecksumError(digest)
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, buf, { mode: 0o600 })
    const written = sha256(readFileSync(tmp))
    if (written !== SPEAKER_MODEL_SHA256) throw new SpeakerModelChecksumError(written)
    renameSync(tmp, dest)
  } catch (error) {
    removeQuiet(tmp)
    throw error
  }
  pinCache.delete(dest)
  if (!fileMatchesSpeakerPin(dest)) {
    removeQuiet(dest)
    throw new SpeakerModelChecksumError('installed-file')
  }
  return dest
}

/**
 * Return a checksum-verified model path. Downloads the pinned file into userData only when neither
 * location already verifies. Callers that must not block a caption should not await this.
 */
export function ensurePinnedSpeakerModel(
  locations: SpeakerModelLocations,
  deps: { fetchImpl?: SpeakerModelFetch; verify?: (path: string) => boolean } = {}
): Promise<string | null> {
  const ready = resolveVerifiedSpeakerModel(locations, deps.verify ?? fileMatchesSpeakerPin)
  if (ready) return Promise.resolve(ready)
  const existing = downloads.get(locations.userData)
  if (existing) return existing
  const fetchImpl = deps.fetchImpl ?? (globalThis.fetch as unknown as SpeakerModelFetch)
  const run = installPinnedSpeakerModel(locations.userData, fetchImpl).finally(() => {
    downloads.delete(locations.userData)
  })
  downloads.set(locations.userData, run)
  return run
}
