/**
 * One pure build of a feedback report. The preview is the same object that would be sent.
 * Log text and the user's text both pass through the caller-supplied scrubber (redactDiagnosticsText).
 */
import { createHash } from 'node:crypto'
import {
  FEEDBACK_BODY_MAX_BYTES,
  FEEDBACK_FILE_NAME,
  FEEDBACK_LOGS_MAX_BYTES,
  FEEDBACK_SCREENSHOT_MAX_BYTES,
  FEEDBACK_SCREENSHOT_MAX_EDGE,
  FeedbackReportV1,
  type FeedbackReport
} from '@shared/feedback-contract'
import type { FeedbackKind } from '@shared/feedback-contract'
import type { FeedbackPreview } from '@shared/feedback-ipc'

const LOG_FILE = /\.log$|^boot-incomplete\.json$|^responsiveness-report\.json$|^crash-state\.json$|^renderer-error.*\.(?:log|json)$/
const CRASH_LOG = /^crash-.*\.log$/

export type FeedbackRedactor = (text: string) => { text: string; total: number }

export interface FeedbackCrashSnapshot {
  prevShutdown: 'clean' | 'unclean' | 'unknown'
  earlyDeath: boolean
  consecutive: number
  dumps: { name: string; bytes: number; mtime: string }[]
}

export interface FeedbackBuildInput {
  input: {
    draftId: string
    kind: FeedbackKind
    text: string
    includeLogs: boolean
    includeScreenshot: boolean
    reportId: string
    createdAt: string
  }
  bundle: { entries: { name: string; bytes: Buffer }[] }
  mtimes?: Record<string, number>
  appInfo: { version: string; packaged: boolean; platform: string; arch: string }
  osVersion: string
  crash: FeedbackCrashSnapshot | null
  screenshot: { jpeg: Buffer; width: number; height: number } | null
}

export type FeedbackBuildResult =
  | { ok: true; payload: FeedbackReport; preview: FeedbackPreview; body: string }
  | { ok: false; error: string }

interface ChosenFile {
  name: string
  bytes: Buffer
  mtime: number
  crash: boolean
}

function byNewest(a: ChosenFile, b: ChosenFile): number {
  return b.mtime - a.mtime || a.name.localeCompare(b.name)
}

function choose(parts: FeedbackBuildInput): { files: ChosenFile[]; crashLogs: number } {
  const mtimes = parts.mtimes ?? {}
  const allowed = parts.bundle.entries.filter(
    (entry) => LOG_FILE.test(entry.name) && FEEDBACK_FILE_NAME.test(entry.name)
  )
  const crashes = allowed
    .filter((entry) => CRASH_LOG.test(entry.name))
    .map((entry) => ({ name: entry.name, bytes: entry.bytes, mtime: mtimes[entry.name] ?? 0, crash: true }))
    .sort(byNewest)
    .slice(0, 5)
  const rest = allowed
    .filter((entry) => !CRASH_LOG.test(entry.name))
    .map((entry) => ({ name: entry.name, bytes: entry.bytes, mtime: mtimes[entry.name] ?? 0, crash: false }))
  return { files: [...crashes, ...rest].sort(byNewest), crashLogs: crashes.length }
}

/** Keep the end of a UTF-8 buffer so a trim does not start on a continuation byte. */
function tail(bytes: Buffer, budget: number): Buffer {
  if (bytes.length <= budget) return bytes
  let start = bytes.length - budget
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1
  return bytes.subarray(start)
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function previewFrom(payload: FeedbackReport, body: string, limitNote: string | null): FeedbackPreview {
  const files =
    payload.diagnostics?.files.map((file) => ({
      name: file.name,
      bytes: Buffer.byteLength(file.text, 'utf8'),
      sha256: file.sha256,
      redactions: file.redactions,
      text: file.text
    })) ?? []
  const shot = payload.screenshot
  return {
    sha256: sha256(Buffer.from(body, 'utf8')),
    bytes: Buffer.byteLength(body, 'utf8'),
    kind: payload.kind,
    text: payload.text,
    files,
    screenshot: shot
      ? {
          width: shot.width,
          height: shot.height,
          bytes: Buffer.from(shot.base64, 'base64').length,
          base64: shot.base64
        }
      : null,
    totalBytes: Buffer.byteLength(body, 'utf8'),
    limitNote
  }
}

interface FittableReport {
  diagnostics: FeedbackReport['diagnostics']
  screenshot: FeedbackReport['screenshot']
}

export interface FittedFeedbackBody<T extends FittableReport = FeedbackReport> {
  payload: T
  logsCut: boolean
  screenshotDropped: boolean
  limitNote: string | null
}

function fitNote(logsCut: boolean, screenshotDropped: boolean): string | null {
  if (logsCut && screenshotDropped) {
    return 'Older logs were cut and the screenshot was left out so the report can be sent.'
  }
  if (logsCut) return 'Older logs were cut so the report can be sent.'
  if (screenshotDropped) return 'The screenshot was left out so the report can be sent.'
  return null
}

/** Shrink a report until its JSON fits. Oldest log text goes first; the screenshot goes only after the logs. */
export function fitFeedbackReportBody<T extends FittableReport>(
  payload: T,
  limit = FEEDBACK_BODY_MAX_BYTES
): FittedFeedbackBody<T> {
  const draft = JSON.parse(JSON.stringify(payload)) as T
  let logsCut = false
  let screenshotDropped = false
  const size = (): number => Buffer.byteLength(JSON.stringify(draft), 'utf8')
  let guard = 0
  while (size() > limit && guard < 10_000) {
    guard += 1
    const before = size()
    const files = draft.diagnostics?.files
    if (files && files.length > 0) {
      const oldest = files[files.length - 1]
      const textBytes = Buffer.from(oldest.text, 'utf8')
      const apply = (budget: number): void => {
        const kept = tail(textBytes, budget)
        oldest.text = kept.toString('utf8')
        oldest.sha256 = sha256(kept)
      }
      // Escaped text costs more JSON bytes than its raw length, so keep the longest tail that fits.
      let lo = 0
      let hi = textBytes.length - 1
      let best = 0
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        apply(mid)
        if (size() <= limit) {
          best = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      apply(best)
      if (oldest.text.length === 0) {
        files.pop()
        if (files.length === 0) draft.diagnostics = null
      }
      logsCut = true
    } else if (draft.screenshot) {
      draft.screenshot = null
      screenshotDropped = true
    } else {
      break
    }
    if (size() >= before) break
  }
  return { payload: draft, logsCut, screenshotDropped, limitNote: fitNote(logsCut, screenshotDropped) }
}

export function buildFeedbackReport(parts: FeedbackBuildInput, redact: FeedbackRedactor): FeedbackBuildResult {
  const chosen = choose(parts)
  let diagnostics: FeedbackReport['diagnostics'] = null
  if (parts.input.includeLogs) {
    const files: NonNullable<FeedbackReport['diagnostics']>['files'] = []
    let remaining = FEEDBACK_LOGS_MAX_BYTES
    for (const file of chosen.files) {
      const redacted = redact(file.bytes.toString('utf8'))
      const full = Buffer.from(redacted.text, 'utf8')
      if (full.length > 0 && remaining <= 0) break
      const slice = tail(full, remaining)
      if (slice.length === 0 && full.length > 0) break
      remaining -= slice.length
      const text = slice.toString('utf8')
      files.push({ name: file.name, sha256: sha256(slice), redactions: redacted.total, text })
    }
    diagnostics = files.length > 0 ? { files } : null
  }
  const scrubbed = redact(parts.input.text)
  const shot = parts.screenshot
  const screenshot =
    parts.input.includeScreenshot &&
    shot &&
    shot.jpeg.length > 0 &&
    shot.jpeg.length <= FEEDBACK_SCREENSHOT_MAX_BYTES &&
    shot.width > 0 &&
    shot.height > 0 &&
    Math.max(shot.width, shot.height) <= FEEDBACK_SCREENSHOT_MAX_EDGE
      ? { mime: 'image/jpeg' as const, width: shot.width, height: shot.height, base64: shot.jpeg.toString('base64') }
      : null
  const dumps = (parts.crash?.dumps ?? [])
    .filter((dump) => FEEDBACK_FILE_NAME.test(dump.name))
    .slice(0, 5)
  const payload = {
    v: 1 as const,
    reportId: parts.input.reportId,
    kind: parts.input.kind,
    text: scrubbed.text,
    createdAt: parts.input.createdAt,
    app: {
      version: parts.appInfo.version,
      packaged: parts.appInfo.packaged,
      platform: parts.appInfo.platform,
      arch: parts.appInfo.arch,
      osVersion: parts.osVersion.slice(0, 40)
    },
    crash: parts.crash
      ? {
          prevShutdown: parts.crash.prevShutdown,
          earlyDeath: parts.crash.earlyDeath,
          consecutive: parts.crash.consecutive,
          crashLogs: chosen.crashLogs,
          dumps
        }
      : null,
    diagnostics,
    screenshot
  }
  const fitted = fitFeedbackReportBody(payload)
  const parsed = FeedbackReportV1.safeParse(fitted.payload)
  if (!parsed.success) return { ok: false, error: 'The report could not be built.' }
  const body = JSON.stringify(parsed.data)
  return { ok: true, payload: parsed.data, preview: previewFrom(parsed.data, body, fitted.limitNote), body }
}
