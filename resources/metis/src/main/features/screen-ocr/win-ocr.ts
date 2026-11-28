/**
 * win-ocr.ts: the typed gateway to resources/win-ocr/metis-win-ocr.ps1, Windows' twin of the macOS Vision OCR in
 * mac-helper.ts. It reads a screenshot with the OCR engine built into Windows 10 and 11: no model ships, nothing is
 * downloaded, nothing leaves the device.
 *
 * Why a long-running PowerShell script: the app ships no native modules (win-ax-helper.ts has the same reasoning),
 * and starting Windows PowerShell plus the WinRT types costs about a second, while one read of a 1080p screen costs
 * about 60 ms once it runs. So the helper starts on the first read, stays up while reads keep coming and stops after
 * a few idle minutes. One read at a time; a second caller waits its turn.
 *
 * Launch contract: the pinned absolute System32 powershell.exe, `-File` with the shipped script and no argument
 * words. The screenshot goes to stdin. Anything missing, slow or malformed reads as null (no text). One process
 * serves every frame. No screen text is ever logged.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  createJsonLineHelperHost,
  type JsonLineHelperHost,
  type JsonLineHelperSpec
} from '../../infra/process/json-line-helper-host'
import { WINDOWS_POWERSHELL } from '../../win-security'
import { formatScreenText, type ScreenTextLine } from './screen-layout'

export const WIN_OCR_SCRIPT_RELATIVE = join('win-ocr', 'metis-win-ocr.ps1')
/** Windows PowerShell start, the WinRT types and the engine's first warm-up read. */
export const WIN_OCR_COLD_TIMEOUT_MS = 15_000
/** A warm read of a 4K screen is a few hundred milliseconds; this is a hung helper, not a slow read. */
export const WIN_OCR_WARM_TIMEOUT_MS = 5_000
/** The helper holds ~60 MB; it goes away when screen reads stop and comes back on the next one. */
export const WIN_OCR_IDLE_STOP_MS = 5 * 60_000
/** The script sets this once, on the one long-lived process. It is never started per frame. */
export const WIN_OCR_PRIORITY_CLASS = 'BelowNormal'

export interface WinOcrResult {
  lang: string
  width: number
  height: number
  ms: number
  lines: ScreenTextLine[]
}

export interface WinOcrLocator {
  platform?: NodeJS.Platform
  resourcesPath?: string
  exists?: (path: string) => boolean
}

/** The shipped script's absolute path, or null off Windows or when the packaged resource is missing. */
export function winOcrScriptPath(locator: WinOcrLocator = {}): string | null {
  if ((locator.platform ?? process.platform) !== 'win32') return null
  const resourcesPath = locator.resourcesPath ?? process.resourcesPath ?? ''
  if (!resourcesPath) return null
  const script = join(resourcesPath, WIN_OCR_SCRIPT_RELATIVE)
  return (locator.exists ?? existsSync)(script) ? script : null
}

export function winOcrHelperPresent(locator: WinOcrLocator = {}): boolean {
  return winOcrScriptPath(locator) !== null
}

export function winOcrSpawnSpec(locator: WinOcrLocator = {}): JsonLineHelperSpec | null {
  const script = winOcrScriptPath(locator)
  if (script === null) return null
  return {
    command: WINDOWS_POWERSHELL,
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
  }
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * One reply line for request `id`: the result, `{ error }` for a reply the helper itself marked as failed, or null
 * for anything that is not a well-formed reply to this request.
 */
export function parseWinOcrReply(line: string, id: number): WinOcrResult | { error: string } | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const reply = value as Record<string, unknown>
  if (reply.ok === false) return { error: typeof reply.error === 'string' ? reply.error.slice(0, 200) : 'unknown' }
  if (reply.id !== id || reply.ok !== true) return null
  if (!isFiniteNumber(reply.width) || !isFiniteNumber(reply.height) || !Array.isArray(reply.lines)) return null
  const lines: ScreenTextLine[] = []
  for (const raw of reply.lines) {
    if (!raw || typeof raw !== 'object') return null
    const l = raw as Record<string, unknown>
    if (typeof l.text !== 'string' || ![l.x, l.y, l.w, l.h].every(isFiniteNumber)) return null
    lines.push({ text: l.text, x: l.x as number, y: l.y as number, w: l.w as number, h: l.h as number })
  }
  return {
    lang: typeof reply.lang === 'string' ? reply.lang : '',
    width: reply.width,
    height: reply.height,
    ms: isFiniteNumber(reply.ms) ? reply.ms : 0,
    lines
  }
}

export interface WinOcrReader {
  /** The positioned screen text for a base64 PNG/JPEG, or null (no OCR, nothing useful, or a failure). */
  read(imageB64: string): Promise<string | null>
  /** The raw lines and boxes, for callers that lay text out themselves. */
  readLines(imageB64: string): Promise<WinOcrResult | null>
  stop(): void
}

export interface WinOcrReaderOptions {
  spec?: () => JsonLineHelperSpec | null
  host?: JsonLineHelperHost
  /** Content-free diagnostics only: an outcome code, never screen text. */
  log?: (message: string) => void
  idleStopMs?: number
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export function createWinOcrReader(options: WinOcrReaderOptions = {}): WinOcrReader {
  const host = options.host ?? createJsonLineHelperHost({ spec: options.spec ?? (() => winOcrSpawnSpec()) })
  const log = options.log ?? (() => undefined)
  const idleStopMs = options.idleStopMs ?? WIN_OCR_IDLE_STOP_MS
  let nextId = 1
  let warm = false
  let queue: Promise<unknown> = Promise.resolve()
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let lastError = ''

  const stop = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    warm = false
    host.stop()
  }

  const armIdleStop = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(stop, idleStopMs)
    idleTimer.unref?.()
  }

  const note = (code: string): void => {
    // Once per distinct outcome: a machine without an OCR language would otherwise log on every window switch.
    if (code === lastError) return
    lastError = code
    log(`[win-ocr] ${code}`)
  }

  const readOnce = async (imageB64: string): Promise<WinOcrResult | null> => {
    const image = imageB64.replace(/\s+/g, '')
    if (!image || !BASE64.test(image)) return null
    const id = nextId++
    const result = await host.send(`${id}\t${image}`, warm ? WIN_OCR_WARM_TIMEOUT_MS : WIN_OCR_COLD_TIMEOUT_MS)
    armIdleStop()
    if (result.kind !== 'reply') {
      warm = false
      note(result.kind)
      return null
    }
    const parsed = parseWinOcrReply(result.line, id)
    if (parsed === null) {
      // Out of step with the helper: start a fresh one rather than read the next reply as this one's.
      stop()
      note('malformed-reply')
      return null
    }
    warm = true
    if ('error' in parsed) {
      note(parsed.error)
      return null
    }
    lastError = ''
    return parsed
  }

  const readLines = (imageB64: string): Promise<WinOcrResult | null> => {
    const turn = queue.then(() => readOnce(imageB64))
    queue = turn.catch(() => undefined)
    return turn.catch(() => null)
  }

  return {
    readLines,
    async read(imageB64) {
      const result = await readLines(imageB64)
      return result ? formatScreenText(result) : null
    },
    stop
  }
}
