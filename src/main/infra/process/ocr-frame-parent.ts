/**
 * Off-main screen frames. Decode, resize, fingerprint and OCR run in one long-lived utility process.
 * Main receives text and a luma print, not pixels to keep.
 */
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { computeLowResourceProfile, marketedRamGB } from '../../../shared/device-budget'
import { storeOcrEngineReason } from '../../../shared/ocr-engine'

/** Local copies of the screen-ocr shapes. Infrastructure does not import a feature. */
interface TilePrint {
  bits: bigint
  level: number
}

interface FramePrint {
  tiles: TilePrint[]
}

interface NormalizedBox {
  x: number
  y: number
  w: number
  h: number
}

interface ScreenTextLine {
  text: string
  x: number
  y: number
  w: number
  h: number
}

interface ScreenText {
  width: number
  height: number
  lines: ScreenTextLine[]
}

interface ScreenReading {
  text: ScreenText
  pictures: NormalizedBox[]
  speakers?: { name: string; score: number }[]
}

export interface EncodedFrame {
  image: string
  width: number
  height: number
  ocrImage?: string
  print: FramePrint | null
}

/** BGRA pixels decoded on main. The utility process runs OCR on them. Main never calls the Rust reader. */
export interface OcrFramePixels {
  data: Uint8Array
  width: number
  height: number
}

interface WirePrint {
  tiles: Array<{ bits: string; level: number }>
}

interface FrameReply {
  id?: string
  type?: string
  print?: WirePrint | null
  image?: string
  width?: number
  height?: number
  ocrImage?: string
  text?: ScreenReading['text'] | null
  pictures?: NormalizedBox[]
  flat?: string | null
  engine?: string
  reason?: unknown
  canEncode?: boolean
  speakers?: unknown
}

type FrameChild = {
  postMessage(message: unknown): void
  on(event: 'message' | 'exit', listener: (payload: unknown) => void): unknown
  kill(): void
}

export interface OcrFrameParent {
  fingerprint(image: string): Promise<FramePrint | null>
  encode(bitmap: Uint8Array, width: number, height: number, visionMaxEdge: number): Promise<EncodedFrame | null>
  readText(image: string, pixels?: OcrFramePixels | null): Promise<string | null>
  readLines(image: string, pixels?: OcrFramePixels | null): Promise<ScreenReading | null>
  /** Accurate mode as positioned lines. `readText` is the same pass as a flat string. */
  readAccurate(image: string, pixels?: OcrFramePixels | null): Promise<ScreenReading | null>
  /** Content-free: which engine served the last read. */
  lastEngine(): 'rust' | 'system' | 'unset'
  /** Content-free: the engine and why it is the one in use. `reason` is null until a report arrives. */
  engineReport(): { active: 'rust' | 'system' | 'unset'; reason: string | null }
  /** False once the utility child reports it lacks Electron `nativeImage` so main skips wasted bitmap IPC. */
  canEncode?(): boolean
  /** Releases the helper: now, or right after the read that is running. The next read starts a fresh one. */
  rest(): void
  stop(): void
}

export interface OcrFrameParentOptions {
  fork?: () => FrameChild
  /** How long one read may sit before the helper is treated as hung. */
  hangMs?: number
  /**
   * With no request for this long the helper process is released. It stays warm while the screen changes; locked, asleep, paused or off, it goes away and the next read starts one.
   */
  idleMs?: number
  now?: () => number
}

const RESTART_BASE_MS = 250
const RESTART_MAX_MS = 8_000
export const OCR_FRAME_IDLE_MS = 120_000
/** `rest()` met a running read: long enough for the second pass of that read, then the helper goes. */
const REST_AFTER_READ_MS = 1_000

/** Idle release from this machine's profile. It outlasts the slowest read pace, so a read does not restart it. */
function tierIdleMs(): number {
  try {
    return computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform).ocrHelperIdleMs
  } catch {
    return OCR_FRAME_IDLE_MS
  }
}

/** A missing reply or an error is a failed read. An empty result is a blank frame, not a crash. */
function speakerScoresOf(raw: unknown): { name: string; score: number }[] {
  if (!Array.isArray(raw)) return []
  const out: { name: string; score: number }[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const name = (item as { name?: unknown }).name
    const score = (item as { score?: unknown }).score
    if (typeof name !== 'string' || typeof score !== 'number' || !Number.isFinite(score)) continue
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 80) continue
    out.push({ name: trimmed, score: Math.max(0, Math.min(1, score)) })
    if (out.length >= 16) break
  }
  return out
}

function assertReadable(reply: FrameReply | null): asserts reply is FrameReply {
  if (reply === null || reply.type === 'error') throw new Error('ocr-read-unavailable')
}

function withPixels(body: Record<string, unknown>, pixels?: OcrFramePixels | null): Record<string, unknown> {
  if (!pixels) return body
  const { data, width, height } = pixels
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return body
  if (!data || data.length < width * height * 4) return body
  return { ...body, bitmap: data, width, height }
}

function restorePrint(wire: WirePrint | null | undefined): FramePrint | null {
  if (!wire || !Array.isArray(wire.tiles) || wire.tiles.length === 0) return null
  const tiles: FramePrint['tiles'] = []
  for (const tile of wire.tiles) {
    if (!tile || typeof tile.bits !== 'string' || typeof tile.level !== 'number') return null
    try {
      tiles.push({ bits: BigInt(tile.bits), level: tile.level })
    } catch {
      return null
    }
  }
  return { tiles }
}

function defaultFork(): FrameChild {
  // Loaded here so a unit test can pass its own fork and never boot Electron.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { utilityProcess } = require('electron') as typeof import('electron')
  return utilityProcess.fork(join(__dirname, 'ocr-frame-host.js'), [], {
    serviceName: 'metis-ocr-frame',
    // All IPC travels over parentPort; unconsumed 'pipe' buffers (4 KB on Windows) can deadlock the child.
    stdio: 'ignore'
  })
}

export function createOcrFrameParent(options: OcrFrameParentOptions = {}): OcrFrameParent {
  const fork = options.fork ?? defaultFork
  const hangMs = options.hangMs ?? 15_000
  const coldAccurateHangMs = Math.max(hangMs, 35_000)
  const idleMs = options.idleMs ?? tierIdleMs()
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const now = options.now ?? (() => Date.now())
  let child: FrameChild | null = null
  let childAccurateWarm = false
  let restAsked = false
  let nextId = 1
  let engine: 'rust' | 'system' | 'unset' = 'unset'
  let reason: string | null = null
  // Electron utilityProcess never exposes electron.nativeImage, so real forks default to main-side encoding
  // from frame 0 (avoiding a 9 MB toBitmap() + IPC round-trip on cold start and after idle restarts).
  let childCanEncode = Boolean(options.fork)
  let crashes = 0
  let retryAt = 0
  let stopping = false
  const pending = new Map<string, (reply: FrameReply | null) => void>()

  const noteEngine = (reply: FrameReply | null): void => {
    if (typeof reply?.canEncode === 'boolean') childCanEncode = reply.canEncode
    if (reply?.engine !== 'rust' && reply?.engine !== 'system') return
    engine = reply.engine
    reason = storeOcrEngineReason(reply.engine, reply.reason)
  }

  const failPending = (): void => {
    for (const done of pending.values()) done(null)
    pending.clear()
  }

  const penalize = (current: FrameChild | null): void => {
    crashes += 1
    const delay = Math.min(RESTART_MAX_MS, RESTART_BASE_MS * 2 ** Math.min(crashes - 1, 5))
    retryAt = now() + delay
    if (current && child === current) {
      child = null
      try {
        current.kill()
      } catch {
        // Already gone.
      }
    }
    failPending()
  }

  const ensureChild = (): FrameChild | null => {
    if (now() < retryAt) return null
    if (child) return child
    try {
      child = fork()
      childAccurateWarm = false
      restAsked = false
    } catch {
      return null
    }
    stopping = false
    const current = child
    current.on('message', (message: unknown) => {
      if (child !== current) return
      const reply = message as FrameReply
      if (!reply || typeof reply !== 'object') return
      if (reply.type === 'engine') {
        noteEngine(reply)
        if (typeof reply.id !== 'string') return
      }
      if (typeof reply.id !== 'string') return
      const done = pending.get(reply.id)
      if (!done) return
      pending.delete(reply.id)
      if (reply.type !== 'error') {
        crashes = 0
        retryAt = 0
      }
      done(reply)
    })
    current.on('exit', () => {
      if (stopping || child !== current) return
      child = null
      penalize(null)
    })
    return current
  }

  const clearIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  /** Release the helper. Not a crash: no backoff, and the next read forks a fresh one at once. */
  const rest = (): void => {
    const idle = child
    if (!idle) return
    if (pending.size > 0) {
      restAsked = true
      return
    }
    clearIdle()
    stopping = true
    child = null
    try {
      idle.kill()
    } catch {
      // Already gone.
    }
  }

  const armIdle = (): void => {
    clearIdle()
    const waitMs = restAsked ? REST_AFTER_READ_MS : idleMs
    if (!child || pending.size > 0 || !(waitMs > 0)) return
    idleTimer = setTimeout(rest, waitMs)
    idleTimer.unref?.()
  }

  const ask = (body: Record<string, unknown>, timeoutOverrideMs?: number): Promise<FrameReply | null> => {
    clearIdle()
    const target = ensureChild()
    if (!target) return Promise.resolve(null)
    const id = String(nextId++)
    const waitMs = timeoutOverrideMs ?? hangMs
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        penalize(target)
        resolve(null)
      }, waitMs)
      pending.set(id, (reply) => {
        clearTimeout(timer)
        resolve(reply)
        armIdle()
      })
      try {
        target.postMessage({ ...body, id })
      } catch {
        clearTimeout(timer)
        pending.delete(id)
        penalize(target)
        resolve(null)
      }
    })
  }

  const readStructured = async (
    mode: 'fast' | 'accurate',
    image: string,
    pixels?: OcrFramePixels | null
  ): Promise<ScreenReading | null> => {
    const budget = mode === 'accurate' && !childAccurateWarm ? coldAccurateHangMs : hangMs
    const reply = await ask(withPixels({ type: 'read', image, mode }, pixels), budget)
    assertReadable(reply)
    if (mode === 'accurate') childAccurateWarm = true
    noteEngine(reply)
    if (!reply.text || !(reply.text.width > 0 && reply.text.height > 0)) return null
    const speakers = speakerScoresOf(reply.speakers)
    return {
      text: reply.text,
      pictures: reply.pictures ?? [],
      ...(speakers.length ? { speakers } : {})
    }
  }

  return {
    async fingerprint(image) {
      const reply = await ask({ type: 'fingerprint', image })
      return restorePrint(reply?.print)
    },
    async encode(bitmap, width, height, visionMaxEdge) {
      const reply = await ask({ type: 'encode', bitmap, width, height, visionMaxEdge })
      if (!reply?.image || !reply.width || !reply.height) return null
      return {
        image: reply.image,
        width: reply.width,
        height: reply.height,
        ...(reply.ocrImage ? { ocrImage: reply.ocrImage } : {}),
        print: restorePrint(reply.print)
      }
    },
    async readText(image, pixels) {
      const budget = !childAccurateWarm ? coldAccurateHangMs : hangMs
      const reply = await ask(withPixels({ type: 'read', image, mode: 'accurate' }, pixels), budget)
      assertReadable(reply)
      childAccurateWarm = true
      noteEngine(reply)
      return typeof reply.flat === 'string' ? reply.flat : null
    },
    async readLines(image, pixels) {
      return readStructured('fast', image, pixels)
    },
    async readAccurate(image, pixels) {
      return readStructured('accurate', image, pixels)
    },
    lastEngine() {
      return engine
    },
    engineReport() {
      return { active: engine, reason }
    },
    canEncode() {
      return childCanEncode
    },
    rest,
    stop() {
      clearIdle()
      stopping = true
      failPending()
      try {
        child?.kill()
      } catch {
        // Already gone.
      }
      child = null
    }
  }
}

let shared: OcrFrameParent | null = null

/** The one frame helper. Tests replace the fork before the first read. */
export function ocrFrames(): OcrFrameParent {
  if (!shared) shared = createOcrFrameParent()
  return shared
}

/** Install a fake utility process, or clear the singleton so the next read uses the real fork. */
export function installOcrFrameParentForTest(fork: (() => FrameChild) | null): void {
  shared?.stop()
  shared = fork ? createOcrFrameParent({ fork }) : null
}
