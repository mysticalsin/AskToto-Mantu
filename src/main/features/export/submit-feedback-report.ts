/**
 * Consent gate for one feedback report. The preview bytes are the redacted log, and those
 * same bytes are the only body a transport can receive. Nothing is handed over unless this
 * call accepts the preview stored for that id. A decline replaces that preview only while
 * the id is not spent and the log is a string. Every other call returns the stored preview
 * when one exists. The shell and the clipboard stay unused: a mailto is not a send.
 */
import { createHash } from 'node:crypto'
import { redactDiagnosticsText } from './diagnostics-redaction'

export interface FeedbackTransport {
  send(body: Uint8Array): void | Promise<void>
}

export interface FeedbackShell {
  openExternal(url: string): void | Promise<void>
}

export interface FeedbackClipboard {
  readText(): string
  writeText(text: string): void
}

export interface FeedbackReportPreview {
  bytes: Uint8Array
  sha256: string
  redactions: number
}

export interface SubmitFeedbackReportInput {
  id: string
  accepted: boolean
  logText: string
  transport: FeedbackTransport
  shell: FeedbackShell
  clipboard: FeedbackClipboard
  /** Caller ledger. This process also remembers ids, so a fresh set cannot send the same id twice. */
  sentIds: Set<string>
  timeoutMs?: number
}

export interface SubmitFeedbackReportResult {
  preview: FeedbackReportPreview
  sent: boolean
}

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_ID_LENGTH = 128
/** Ids handed to a transport, including when the caller forgot to reuse its ledger. */
const spentIds = new Set<string>()
/** Redacted preview kept until that id is sent. Unsent entries are not evicted. */
const previews = new Map<string, FeedbackReportPreview>()

function held(id: string, sentIds: Set<string>): boolean {
  return spentIds.has(id) || sentIds.has(id)
}

function hold(id: string, sentIds: Set<string>): void {
  spentIds.add(id)
  sentIds.add(id)
}

function release(id: string, sentIds: Set<string>): void {
  spentIds.delete(id)
  sentIds.delete(id)
}

function previewReport(logText: string): FeedbackReportPreview {
  const redacted = redactDiagnosticsText(logText)
  const bytes = new Uint8Array(Buffer.from(redacted.text, 'utf8'))
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    redactions: redacted.total
  }
}

function publish(preview: FeedbackReportPreview): FeedbackReportPreview {
  return {
    bytes: new Uint8Array(preview.bytes),
    sha256: preview.sha256,
    redactions: preview.redactions
  }
}

function channelsReady(input: SubmitFeedbackReportInput): boolean {
  const { shell, clipboard, transport } = input
  if (!shell || typeof shell.openExternal !== 'function') return false
  if (!clipboard || typeof clipboard.readText !== 'function' || typeof clipboard.writeText !== 'function') {
    return false
  }
  return Boolean(transport && typeof transport.send === 'function')
}

function resolveTimeout(value: number | undefined): number | null {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(value) || value <= 0) return null
  return value
}

function emptyResult(): SubmitFeedbackReportResult {
  return { preview: publish(previewReport('')), sent: false }
}

/**
 * Preview is the redacted log kept for that id until a send succeeds. A new log is stored
 * only for a decline while that id is not spent and the log is a string. Accept, a spent
 * id, or a non-string log leaves the stored preview in place and returns it. Send happens
 * only for an explicit accept of a new id, at most 128 characters, and the transport
 * receives a copy of that preview. This process remembers the id even when the caller
 * passes a new ledger. A thrown or rejected send releases the id. A send that does not
 * settle keeps the id; if it later fails, the id is released so a later decline can replace
 * the preview and the same id can be accepted again.
 */
export async function submitFeedbackReport(input: SubmitFeedbackReportInput): Promise<SubmitFeedbackReportResult> {
  if (!input || typeof input !== 'object') return emptyResult()
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const idOk = id.length > 0 && id.length <= MAX_ID_LENGTH
  const cached = idOk ? previews.get(id) : undefined
  const logText: unknown = input.logText
  // The caller ledger does not freeze the preview. Only this process's spent set does.
  const spent = idOk && spentIds.has(id)

  let preview: FeedbackReportPreview
  if (input.accepted !== true && !spent && typeof logText === 'string') {
    preview = previewReport(logText)
    if (idOk) previews.set(id, preview)
  } else if (cached) {
    preview = cached
  } else if (typeof logText !== 'string') {
    return emptyResult()
  } else {
    preview = previewReport(logText)
    if (idOk && !spent) previews.set(id, preview)
  }

  const shown = publish(preview)
  if (input.accepted !== true) return { preview: shown, sent: false }

  const wait = resolveTimeout(input.timeoutMs)
  const ledger = input.sentIds instanceof Set ? input.sentIds : null
  if (!idOk || ledger === null || wait === null || !channelsReady(input)) {
    return { preview: shown, sent: false }
  }
  if (held(id, ledger)) return { preview: shown, sent: false }

  hold(id, ledger)
  const body = new Uint8Array(preview.bytes)
  let pending: Promise<void>
  try {
    pending = Promise.resolve(input.transport.send(body))
  } catch {
    release(id, ledger)
    return { preview: shown, sent: false }
  }

  const quiet = pending.then(
    () => 'ok' as const,
    () => 'err' as const
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), wait)
  })
  try {
    const outcome = await Promise.race([quiet, timeout])
    if (outcome === 'ok') {
      previews.delete(id)
      return { preview: shown, sent: true }
    }
    if (outcome === 'err') {
      release(id, ledger)
      return { preview: shown, sent: false }
    }
    void quiet.then((result) => {
      if (result === 'ok') previews.delete(id)
      else release(id, ledger)
    })
    return { preview: shown, sent: false }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
