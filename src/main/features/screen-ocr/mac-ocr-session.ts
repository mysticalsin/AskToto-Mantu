/**
 * One long-lived macOS OCR helper. Requests are `id<TAB>base64` lines. Replies are one JSON line.
 * The process stays up between frames and exits after an idle minute. A crash starts a new one
 * on the next read. No screen text is logged.
 */
import {
  createJsonLineHelperHost,
  type JsonLineHelperHost,
  type JsonLineHelperSpec
} from '../../infra/process/json-line-helper-host'

export const MAC_OCR_SERVE_ARGS = ['ocr', '--serve'] as const
export const MAC_OCR_IDLE_MS = 60_000
export const MAC_OCR_TIMEOUT_MS = 8_000
export const MAC_OCR_BACKOFF_FAILURES = 3
export const MAC_OCR_BACKOFF_MS = 60_000

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export interface MacOcrLine {
  text: string
  confidence: number
  box: [number, number, number, number]
}

export interface MacOcrPayload {
  width: number
  height: number
  lines: MacOcrLine[]
}

export interface MacOcrSessionOptions {
  host?: JsonLineHelperHost
  spec?: () => JsonLineHelperSpec | null
  idleStopMs?: number
  backoffMs?: number
  now?: () => number
  log?: (message: string) => void
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function parseMacOcrReply(line: string, id: number): MacOcrPayload | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const reply = value as Record<string, unknown>
  if (reply.id !== id || reply.ok !== true) return null
  if (!isFiniteNumber(reply.width) || !isFiniteNumber(reply.height) || !Array.isArray(reply.lines)) return null
  const lines: MacOcrLine[] = []
  for (const raw of reply.lines) {
    if (!raw || typeof raw !== 'object') return null
    const item = raw as Record<string, unknown>
    if (typeof item.text !== 'string' || !isFiniteNumber(item.confidence) || !Array.isArray(item.box)) return null
    if (item.box.length !== 4 || !item.box.every(isFiniteNumber)) return null
    const box = item.box as number[]
    lines.push({
      text: item.text,
      confidence: item.confidence,
      box: [box[0] ?? 0, box[1] ?? 0, box[2] ?? 0, box[3] ?? 0]
    })
  }
  return { width: reply.width, height: reply.height, lines }
}

export function createMacOcrSession(options: MacOcrSessionOptions = {}): {
  read(imageB64: string): Promise<MacOcrPayload | null>
  stop(): void
} {
  const host = options.host ?? createJsonLineHelperHost({ spec: options.spec ?? (() => null) })
  const log = options.log ?? (() => undefined)
  const idleStopMs = options.idleStopMs ?? MAC_OCR_IDLE_MS
  const backoffMs = options.backoffMs ?? MAC_OCR_BACKOFF_MS
  const now = options.now ?? Date.now
  let nextId = 1
  let busy = false
  const waiters: Array<() => void> = []
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let lastCode = ''
  let consecutiveFailures = 0
  let backoffUntilMs = 0

  const stop = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    host.stop()
  }

  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(stop, idleStopMs)
    idleTimer.unref?.()
  }

  const note = (code: string): void => {
    if (code === lastCode) return
    lastCode = code
    log(`[mac-ocr] ${code}`)
  }

  const readOnce = async (imageB64: string): Promise<MacOcrPayload | null> => {
    const image = imageB64.replace(/\s+/g, '')
    if (!image || !BASE64.test(image)) return null
    if (backoffUntilMs > now()) return null
    const id = nextId++
    const result = await host.send(`${id}\t${image}`, MAC_OCR_TIMEOUT_MS)
    armIdle()
    if (result.kind !== 'reply') {
      // The helper may still be on the previous id. Kill it so the next request starts at 1.
      stop()
      nextId = 1
      consecutiveFailures += 1
      if (consecutiveFailures >= MAC_OCR_BACKOFF_FAILURES && backoffMs > 0) {
        backoffUntilMs = now() + backoffMs
      }
      note(result.kind)
      return null
    }
    const parsed = parseMacOcrReply(result.line, id)
    if (!parsed) {
      stop()
      nextId = 1
      consecutiveFailures += 1
      if (consecutiveFailures >= MAC_OCR_BACKOFF_FAILURES && backoffMs > 0) {
        backoffUntilMs = now() + backoffMs
      }
      note('malformed-reply')
      return null
    }
    consecutiveFailures = 0
    backoffUntilMs = 0
    lastCode = ''
    return parsed
  }

  const read = (imageB64: string): Promise<MacOcrPayload | null> => {
    if (busy) {
      return new Promise((resolve) => {
        waiters.push(() => {
          void read(imageB64).then(resolve, () => resolve(null))
        })
      })
    }
    busy = true
    // readOnce runs until its first await, so the helper is listening before this returns.
    return readOnce(imageB64).then(
      (value) => {
        busy = false
        waiters.shift()?.()
        return value
      },
      () => {
        busy = false
        waiters.shift()?.()
        return null
      }
    )
  }

  return { read, stop }
}
