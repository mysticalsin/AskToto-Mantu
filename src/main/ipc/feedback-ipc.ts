/**
 * Feedback IPC. The renderer supplies a draft id and the words the owner typed. Paths, screenshots and
 * log bytes stay in this process. Every handler checks the sender, then auth, before it touches anything.
 */
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { FEEDBACK_FILE_NAME, type FeedbackReport } from '@shared/feedback-contract'
import {
  FEEDBACK_IPC,
  FeedbackDraftInputSchema,
  type FeedbackAvailability,
  type FeedbackBeginResult,
  type FeedbackCrashOffer,
  type FeedbackDraftInput,
  type FeedbackPreviewResult,
  type FeedbackSendResult,
  type FeedbackZipPreview
} from '@shared/feedback-ipc'
import { collectDiagnosticsBundle } from '../features/export/diagnostics-bundle'
import { DIAGNOSTICS_MANIFEST_NAME } from '../features/export/diagnostics-bundle'
import { redactDiagnosticsText } from '../features/export/diagnostics-redaction'
import { buildDiagnosticsZip, type DiagnosticsZip } from '../features/export/diagnostics-zip'
import { crashMeta, crashOffer, writeCrashAck } from '../features/feedback/crash-offer'
import { createFeedbackOutbox } from '../features/feedback/outbox'
import {
  buildFeedbackReport,
  type FeedbackBuildResult,
  type FeedbackRedactor
} from '../features/feedback/report-builder'
import { captureOverlay, type OverlayCapture } from '../features/feedback/screenshot'
import { ticketIdFromReportId } from '../features/feedback/ticket-email-dispatch'
import { sendFeedback } from '../features/feedback/transport'
import type { ExportService } from '../features/export/export-service'

const AUTH_ERROR = 'Sign in with your Mantu account first.'
const BUILD_ERROR = 'The report could not be built.'
const SAVE_INSTEAD = 'Save the report instead.'
const DRAFT_TTL_MS = 10 * 60 * 1000

type Built = Extract<FeedbackBuildResult, { ok: true }> & {
  /** The redacted diagnostics zip that email and save attach. Null for logs off and for the Operator path. */
  zip: DiagnosticsZip | null
}

interface HeldDraft {
  at: number
  screenshot: { jpeg: Buffer; width: number; height: number } | null
  built: { key: string; result: Built } | null
  /** The transport as it was when the draft began, so preview and send agree on the zip whatever happens after. */
  transport: FeedbackAvailability['transport']
  /** A build in flight, so a second prepare with the same input waits for it instead of building again. */
  pending: { key: string; promise: Promise<Built | { ok: false; error: string }> } | null
}

export interface FeedbackIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  overlay: () => OverlayCapture | null
  userDataPath: () => string
  downloadsPath: () => string
  appInfo: () => { version: string; packaged: boolean; platform: string; arch: string }
  osVersion: () => string
  priorShutdown: () => 'clean' | 'unclean' | 'unknown'
  earlyDeath: () => { consecutive: number } | null
  /** True while Listen or dictation is in progress. A throw is treated as active. */
  captureActive: () => boolean
  exporter: ExportService
  audit: (event: 'feedback.send' | 'feedback.save', data: Record<string, unknown>) => void
  transport: () => { url: string; secret: string } | null
  deviceId: () => string | null
  enrollState: () => 'unenrolled' | 'enrolled' | 'revoked'
  encrypt?: (plain: string) => Buffer
  decrypt?: (buf: Buffer) => string
  encryptionAvailable?: () => boolean
  localTicketDispatch?: (
    report: FeedbackReport,
    rawBody: string,
    zip?: Buffer | null,
    openDraft?: boolean
  ) => Promise<{
    ok: boolean
    ticketId: string
    delivery?: 'outlook-desktop-eml' | 'outlook-web' | 'mailto'
    attachedLogName?: string
    attachedLogFiles?: number
    attachedLogBytes?: number
    attachedZipName?: string
    attachedZipBytes?: number
    outlookWebUrl?: string
    mailtoUrl?: string
    copyText?: string
  }>
  fetchImpl?: typeof fetch
  now?: () => number
  newId?: () => string
}

const redact: FeedbackRedactor = (text) => {
  const result = redactDiagnosticsText(text)
  return { text: result.text, total: result.total }
}

function localName(name: string): boolean {
  return FEEDBACK_FILE_NAME.test(name) && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')
}

export function registerFeedbackIpc(deps: FeedbackIpcDependencies): { drain: () => Promise<void> } {
  const { ipcMain, assertMainWindow, requireAuth } = deps
  const drafts = new Map<string, HeldDraft>()
  const now = (): number => deps.now?.() ?? Date.now()
  const newId = (): string => deps.newId?.() ?? randomUUID()

  function availability(): FeedbackAvailability {
    // A revoked computer is refused by send(), so only saving is offered.
    if (deps.enrollState() === 'revoked') return { transport: 'none' }
    const ready = deps.enrollState() === 'enrolled' && deps.transport() !== null && deps.deviceId() !== null
    if (ready) return { transport: 'operator' }
    if (deps.localTicketDispatch) return { transport: 'email' }
    return { transport: 'none' }
  }

  function sweep(at: number): void {
    for (const [id, draft] of drafts) {
      if (at - draft.at >= DRAFT_TTL_MS) drafts.delete(id)
    }
  }

  function held(id: string, at: number): HeldDraft | null {
    sweep(at)
    const draft = drafts.get(id)
    if (!draft || at - draft.at >= DRAFT_TTL_MS) {
      drafts.delete(id)
      return null
    }
    return draft
  }

  async function mtimes(userData: string, names: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {}
    for (const name of names) {
      if (!localName(name)) continue
      for (const dir of [join(userData, 'logs'), userData]) {
        try {
          out[name] = (await stat(join(dir, name))).mtimeMs
          break
        } catch {
          /* the same file name can live in logs or beside them */
        }
      }
    }
    return out
  }

  async function prepare(raw: unknown, at: number): Promise<Built | { ok: false; error: string }> {
    const parsed = FeedbackDraftInputSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: BUILD_ERROR }
    const draft = held(parsed.data.draftId, at)
    if (!draft) return { ok: false, error: 'That draft expired. Start again.' }
    // The Operator carries the tail-cut logs only; the zip goes by email and by save.
    const wantsZip = parsed.data.includeLogs && draft.transport !== 'operator'
    const key = `${inputKey(parsed.data)}|zip:${wantsZip}`
    if (draft.built?.key === key) return draft.built.result
    if (draft.pending?.key === key) return draft.pending.promise
    const promise = buildPrepared(parsed.data, draft, at, wantsZip)
    draft.pending = { key, promise }
    try {
      const result = await promise
      if (result.ok) draft.built = { key, result }
      return result
    } finally {
      if (draft.pending?.promise === promise) draft.pending = null
    }
  }

  async function buildPrepared(
    input: FeedbackDraftInput,
    draft: HeldDraft,
    at: number,
    wantsZip: boolean
  ): Promise<Built | { ok: false; error: string }> {
    const userData = deps.userDataPath()
    const info = deps.appInfo()
    const bundle = await collectDiagnosticsBundle({ userData, ...info })
    const early = deps.earlyDeath()
    const meta = await crashMeta(userData)
    const built = buildFeedbackReport(
      {
        input: { ...input, reportId: newId(), createdAt: new Date(at).toISOString() },
        bundle,
        mtimes: await mtimes(
          userData,
          bundle.entries.map((entry) => entry.name)
        ),
        appInfo: info,
        osVersion: deps.osVersion(),
        crash: {
          prevShutdown: deps.priorShutdown(),
          earlyDeath: early !== null,
          consecutive: early?.consecutive ?? 0,
          dumps: meta.dumps
        },
        screenshot: draft.screenshot
      },
      redact
    )
    if (!built.ok) return built
    return { ...built, zip: wantsZip ? await zipFor(built, bundle, info) : null }
  }

  async function zipFor(
    built: Extract<FeedbackBuildResult, { ok: true }>,
    bundle: Awaited<ReturnType<typeof collectDiagnosticsBundle>>,
    info: ReturnType<FeedbackIpcDependencies['appInfo']>
  ): Promise<DiagnosticsZip | null> {
    try {
      const { reportId, kind, createdAt, crash } = built.payload
      return await buildDiagnosticsZip({
        files: bundle.entries.filter((entry) => entry.name !== DIAGNOSTICS_MANIFEST_NAME),
        redactions: bundle.redactions,
        app: info,
        report: { reportId, ticketId: ticketIdFromReportId(reportId), kind, createdAt, crash },
        now: () => new Date(now())
      })
    } catch {
      return null // a zip that cannot be built never blocks the report
    }
  }

  const queue = createFeedbackOutbox({
    userData: deps.userDataPath(),
    encrypt: deps.encrypt,
    decrypt: deps.decrypt,
    encryptionAvailable: deps.encryptionAvailable
  })

  ipcMain.handle(FEEDBACK_IPC.begin, async (e): Promise<FeedbackBeginResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, availability: availability(), error: AUTH_ERROR }
    const at = now()
    sweep(at)
    const overlay = deps.overlay()
    const screenshot = overlay ? await captureOverlay(overlay) : null
    const draftId = newId()
    drafts.set(draftId, { at, screenshot, built: null, transport: availability().transport, pending: null })
    const timer = setTimeout(() => {
      const current = drafts.get(draftId)
      if (current && current.at === at && now() - current.at >= DRAFT_TTL_MS) drafts.delete(draftId)
    }, DRAFT_TTL_MS)
    timer.unref?.()
    return { ok: true, draftId, availability: availability() }
  })

  ipcMain.handle(FEEDBACK_IPC.preview, async (e, raw: unknown): Promise<FeedbackPreviewResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: AUTH_ERROR }
    try {
      const built = await prepare(raw, now())
      if (!built.ok) return built
      return { ok: true, ...built.preview, ...(built.zip ? { zip: zipPreview(built.zip) } : {}) }
    } catch {
      return { ok: false, error: BUILD_ERROR }
    }
  })

  ipcMain.handle(FEEDBACK_IPC.send, async (e, raw: unknown): Promise<FeedbackSendResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, status: 'cancelled', error: AUTH_ERROR }
    try {
      const at = now()
      const built = await prepare(raw, at)
      if (!built.ok) return { ok: false, status: 'cancelled', error: built.error }
      const draftId = (raw as FeedbackDraftInput).draftId
      const state = deps.enrollState()
      if (state === 'revoked') {
        drafts.delete(draftId)
        return { ok: false, status: 'cancelled' }
      }
      const transport = deps.transport()
      const deviceId = deps.deviceId()
      if (state === 'enrolled' && transport && deviceId) {
        const pushedOut = await queue.enqueue(built.payload, at)
        const fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis)
        const report = await queue.drain(
          (payload) => sendFeedback(payload, { url: transport.url, secret: transport.secret, deviceId }, fetchImpl),
          at
        )
        const result = finishSend(built, report, deps, await queue.pending(built.payload.reportId))
        // An older report that just left the queue untaken gets its draft too. This one is handled below.
        await draftUntaken([...pushedOut, ...report.untaken].filter((r) => r.reportId !== built.payload.reportId))
        // One way per report: a mail is opened only for a report the service refused. A queued one goes later.
        const localReceipt = deps.localTicketDispatch
          ? await Promise.resolve(deps.localTicketDispatch(built.payload, built.body, null, !result.ok)).catch(
              () => undefined
            )
          : undefined
        drafts.delete(draftId)
        if (!localReceipt?.ok) return result
        if (!result.ok) {
          deps.audit('feedback.send', sendMeta(built, false))
          return draftResult(localReceipt)
        }
        return {
          ...result,
          ticketId: localReceipt.ticketId,
          delivery: 'operator',
          ...(localReceipt.attachedLogName ? { attachedLogName: localReceipt.attachedLogName } : {}),
          ...(typeof localReceipt.attachedLogFiles === 'number'
            ? { attachedLogFiles: localReceipt.attachedLogFiles }
            : {}),
          ...(typeof localReceipt.attachedLogBytes === 'number'
            ? { attachedLogBytes: localReceipt.attachedLogBytes }
            : {})
        }
      }
      if (deps.localTicketDispatch) {
        const dispatched = await deps.localTicketDispatch(built.payload, built.body, built.zip?.bytes ?? null)
        if (!dispatched.ok) return { ok: false, status: 'cancelled', error: SAVE_INSTEAD }
        drafts.delete(draftId)
        deps.audit('feedback.send', sendMeta(built, false))
        return draftResult(dispatched)
      }
      if (state === 'unenrolled') {
        await queue.enqueue(built.payload, at)
        await queue.drain(async () => ({ ok: false, unenrolled: true }), at)
        drafts.delete(draftId)
        deps.audit('feedback.send', sendMeta(built, true))
        return { ok: true, status: 'queued' }
      }
      return { ok: false, status: 'cancelled', error: SAVE_INSTEAD }
    } catch {
      return { ok: false, status: 'cancelled', error: BUILD_ERROR }
    }
  })

  ipcMain.handle(FEEDBACK_IPC.save, async (e, raw: unknown): Promise<FeedbackSendResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, status: 'cancelled', error: AUTH_ERROR }
    try {
      const at = now()
      const built = await prepare(raw, at)
      if (!built.ok) return { ok: false, status: 'cancelled', error: built.error }
      const entries: { name: string; bytes: Buffer }[] = [
        { name: 'report.json', bytes: Buffer.from(built.body, 'utf8') }
      ]
      if (built.payload.screenshot) {
        entries.push({ name: 'screenshot.jpg', bytes: Buffer.from(built.payload.screenshot.base64, 'base64') })
      }
      if (built.zip) entries.push({ name: built.zip.name, bytes: built.zip.bytes })
      const stamp = new Date(at).toISOString().slice(0, 16).replace(/[:T]/g, '-')
      const result = await deps.exporter.exportDirectory({
        kind: 'feedback-report',
        label: 'feedback report',
        entries,
        dialog: {
          title: 'Save report',
          defaultPath: join(deps.downloadsPath(), `Metis-feedback-${stamp}`),
          buttonLabel: 'Choose destination'
        }
      })
      drafts.delete((raw as FeedbackDraftInput).draftId)
      if (!result.ok) {
        return 'cancelled' in result
          ? { ok: false, status: 'cancelled' }
          : { ok: false, status: 'cancelled', error: 'Could not save the report.' }
      }
      deps.audit('feedback.save', sendMeta(built, false))
      return { ok: true, status: 'saved' }
    } catch {
      return { ok: false, status: 'cancelled', error: 'Could not save the report.' }
    }
  })

  ipcMain.handle(FEEDBACK_IPC.cancel, async (e, raw: unknown): Promise<FeedbackSendResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, status: 'cancelled', error: AUTH_ERROR }
    const id = raw && typeof raw === 'object' && 'draftId' in raw ? (raw as { draftId?: unknown }).draftId : null
    if (typeof id === 'string') drafts.delete(id)
    return { ok: true, status: 'cancelled' }
  })

  ipcMain.handle(FEEDBACK_IPC.crashOffer, async (e): Promise<FeedbackCrashOffer> => {
    assertMainWindow(e)
    if (!requireAuth()) return { offer: false }
    if (captureIsActive(deps.captureActive)) return { offer: false }
    const offer = await crashOffer({
      userData: deps.userDataPath(),
      prevShutdown: deps.priorShutdown(),
      earlyDeath: deps.earlyDeath() !== null,
      nowMs: now()
    })
    if (!offer) return { offer: false }
    if (captureIsActive(deps.captureActive)) return { offer: false }
    return { offer: true, kind: 'crash' }
  })

  ipcMain.handle(FEEDBACK_IPC.crashAck, async (e): Promise<{ ok: boolean }> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false }
    await writeCrashAck(deps.userDataPath(), now())
    return { ok: true }
  })

  async function drainQueued(at: number): Promise<void> {
    const state = deps.enrollState()
    if (state === 'revoked') {
      await queue.drain(async () => ({ ok: false, revoked: true }), at)
      return
    }
    if (state === 'unenrolled') {
      if (captureIsActive(deps.captureActive)) return
      await draftUntaken((await queue.drain(async () => ({ ok: false, unenrolled: true }), at)).untaken)
      return
    }
    const transport = deps.transport()
    const deviceId = deps.deviceId()
    if (state !== 'enrolled' || !transport || !deviceId) return
    // A refusal opens a mail window, which must not appear over a meeting: the queue waits.
    if (captureIsActive(deps.captureActive)) return
    const fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis)
    const report = await queue.drain(
      (payload) => sendFeedback(payload, { url: transport.url, secret: transport.secret, deviceId }, fetchImpl),
      at
    )
    await draftUntaken(report.untaken)
  }

  /** A queued report the service never took goes to a mail draft, as one refused at once does. */
  async function draftUntaken(reports: FeedbackReport[]): Promise<void> {
    for (const report of reports) {
      await deps.localTicketDispatch?.(report, JSON.stringify(report), null, true).catch(() => undefined)
    }
  }

  return {
    drain: () => drainQueued(now())
  }
}

type LocalTicket = Awaited<ReturnType<NonNullable<FeedbackIpcDependencies['localTicketDispatch']>>>

/** The answer for a report that now waits in a mail for the person to send. */
function draftResult(ticket: LocalTicket): FeedbackSendResult {
  return {
    ok: true,
    status: 'sent',
    ticketId: ticket.ticketId,
    delivery: ticket.delivery ?? (ticket.outlookWebUrl ? 'outlook-web' : 'mailto'),
    ...(ticket.attachedLogName ? { attachedLogName: ticket.attachedLogName } : {}),
    ...(typeof ticket.attachedLogFiles === 'number' ? { attachedLogFiles: ticket.attachedLogFiles } : {}),
    ...(typeof ticket.attachedLogBytes === 'number' ? { attachedLogBytes: ticket.attachedLogBytes } : {}),
    ...(ticket.attachedZipName ? { attachedZipName: ticket.attachedZipName } : {}),
    ...(typeof ticket.attachedZipBytes === 'number' ? { attachedZipBytes: ticket.attachedZipBytes } : {}),
    ...(ticket.outlookWebUrl ? { outlookWebUrl: ticket.outlookWebUrl } : {}),
    ...(ticket.mailtoUrl ? { mailtoUrl: ticket.mailtoUrl } : {}),
    ...(ticket.copyText ? { copyText: ticket.copyText } : {})
  }
}

function zipPreview(zip: DiagnosticsZip): FeedbackZipPreview {
  return { name: zip.name, bytes: zip.bytes.length, entries: zip.entries, note: zip.note }
}

function captureIsActive(read: () => boolean): boolean {
  try {
    return read() === true
  } catch {
    return true
  }
}

function inputKey(input: FeedbackDraftInput): string {
  return JSON.stringify({
    kind: input.kind,
    text: input.text,
    includeLogs: input.includeLogs,
    includeScreenshot: input.includeScreenshot
  })
}

function finishSend(
  built: Built,
  report: { sent: string[]; queued: string[]; dropped: string[] },
  deps: FeedbackIpcDependencies,
  stillQueued: boolean
): FeedbackSendResult {
  const id = built.payload.reportId
  if (report.dropped.includes(id)) return { ok: false, status: 'cancelled', error: 'The report was rejected.' }
  if (report.sent.includes(id) || !stillQueued) {
    deps.audit('feedback.send', sendMeta(built, false))
    return { ok: true, status: 'sent' }
  }
  deps.audit('feedback.send', sendMeta(built, true))
  return { ok: true, status: 'queued' }
}

function sendMeta(built: Built, queued: boolean): Record<string, unknown> {
  return {
    kind: built.payload.kind,
    files: built.payload.diagnostics?.files.length ?? 0,
    screenshot: built.payload.screenshot !== null,
    bytes: built.preview.bytes,
    queued
  }
}
