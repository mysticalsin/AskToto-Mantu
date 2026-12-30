/**
 * Encrypted feedback outbox. Callers pass encryptSecret and decryptSecret; this file never writes the
 * report as plaintext. Five reports, 14 days, oldest dropped first. A missing cipher drops the screenshot only.
 */
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FEEDBACK_UUID_V4, type FeedbackReport } from '@shared/feedback-contract'
import { mainLog } from '../../logger'
import { backoffForAttempt } from '../../operator-queue'
import { clampRetryAfterMs } from './retry-after'
import { decryptSecret, encryptSecret } from '../../secrets'
import { encryptionAvailable as encryptionIsAvailable } from '../../store'

export const FEEDBACK_OUTBOX_DIR = 'feedback-outbox'
export const FEEDBACK_OUTBOX_MAX = 5
export const FEEDBACK_OUTBOX_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

export interface FeedbackSendAttempt {
  ok: boolean
  status?: number
  retryAfterMs?: number
  network?: boolean
  revoked?: boolean
  unenrolled?: boolean
}

export interface FeedbackDrainReport {
  sent: string[]
  queued: string[]
  dropped: string[]
  /** Reports removed although the service never took them. A revoked computer's reports are not among them. */
  untaken: FeedbackReport[]
}

interface StoredReport {
  v: 1
  enqueuedAt: number
  attempts: number
  nextAttemptAt: number
  payload: FeedbackReport
}

export interface FeedbackOutbox {
  /** Resolves with the older reports this one pushed out of the outbox, by age or by number. */
  enqueue(payload: FeedbackReport, nowMs: number): Promise<FeedbackReport[]>
  drain(send: (payload: FeedbackReport) => Promise<FeedbackSendAttempt>, nowMs: number): Promise<FeedbackDrainReport>
  pending(id: string): Promise<boolean>
}

export function classifyFeedbackSend(result: FeedbackSendAttempt): 'sent' | 'drop' | 'retry' | 'wait' {
  if (result.revoked) return 'drop'
  if (result.unenrolled) return 'wait'
  if (result.ok) return 'sent'
  if (result.network || result.status === undefined) return 'retry'
  const status = result.status
  if (status === 404 || status === 408 || status === 429 || status >= 500) return 'retry'
  if (status >= 400 && status < 500) return 'drop'
  return 'retry'
}

export function createFeedbackOutbox(opts: {
  userData: string
  encrypt?: (plain: string) => Buffer
  decrypt?: (buf: Buffer) => string
  encryptionAvailable?: () => boolean
}): FeedbackOutbox {
  const encrypt = opts.encrypt ?? ((plain: string) => encryptSecret(plain))
  const decrypt = opts.decrypt ?? ((buf: Buffer) => decryptSecret(buf))
  const available = opts.encryptionAvailable ?? encryptionIsAvailable
  const dir = join(opts.userData, FEEDBACK_OUTBOX_DIR)

  async function readAll(): Promise<StoredReport[]> {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return []
    }
    const items: StoredReport[] = []
    for (const name of names) {
      if (!name.endsWith('.bin')) continue
      const id = name.slice(0, -4)
      if (!FEEDBACK_UUID_V4.test(id)) continue
      try {
        const parsed = JSON.parse(decrypt(await readFile(join(dir, name)))) as StoredReport
        if (parsed?.v === 1 && parsed.payload?.reportId === id) items.push(parsed)
        else await rm(join(dir, name), { force: true })
      } catch {
        await rm(join(dir, name), { force: true }).catch(() => undefined)
      }
    }
    return items
  }

  async function writeItem(item: StoredReport): Promise<void> {
    if (!FEEDBACK_UUID_V4.test(item.payload.reportId)) return
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, `${item.payload.reportId}.bin`)
    await writeFile(path, encrypt(JSON.stringify(item)), { mode: 0o600 })
    await chmod(path, 0o600)
  }

  async function remove(id: string): Promise<void> {
    if (!FEEDBACK_UUID_V4.test(id)) return
    await rm(join(dir, `${id}.bin`), { force: true })
  }

  function storable(payload: FeedbackReport): FeedbackReport {
    return available() || payload.screenshot === null ? payload : { ...payload, screenshot: null }
  }

  let tail: Promise<void> = Promise.resolve()
  function turn<T>(work: () => Promise<T>): Promise<T> {
    const run = tail.then(work, work)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async function enqueue(payload: FeedbackReport, nowMs: number): Promise<FeedbackReport[]> {
    const current = await readAll()
    const kept = current.filter((item) => nowMs - item.enqueuedAt <= FEEDBACK_OUTBOX_MAX_AGE_MS)
    const next: StoredReport = {
      v: 1,
      enqueuedAt: nowMs,
      attempts: 0,
      nextAttemptAt: nowMs,
      payload: storable(payload)
    }
    const items = [...kept.filter((item) => item.payload.reportId !== payload.reportId), next]
    items.sort((a, b) => a.enqueuedAt - b.enqueuedAt || a.payload.reportId.localeCompare(b.payload.reportId))
    while (items.length > FEEDBACK_OUTBOX_MAX) items.shift()
    const untaken: FeedbackReport[] = []
    for (const item of current) {
      if (!items.some((keptItem) => keptItem.payload.reportId === item.payload.reportId)) {
        untaken.push(item.payload)
        await remove(item.payload.reportId)
      }
    }
    for (const item of items) await writeItem(item)
    return untaken
  }

  async function drain(
    send: (payload: FeedbackReport) => Promise<FeedbackSendAttempt>,
    nowMs: number
  ): Promise<FeedbackDrainReport> {
    const current = await readAll()
    const sent: string[] = []
    const queued: string[] = []
    const dropped: string[] = []
    const untaken: FeedbackReport[] = []
    const due: StoredReport[] = []
    for (const item of current) {
      if (nowMs - item.enqueuedAt > FEEDBACK_OUTBOX_MAX_AGE_MS) {
        dropped.push(item.payload.reportId)
        untaken.push(item.payload)
        await remove(item.payload.reportId)
      } else due.push(item)
    }
    due.sort((a, b) => a.enqueuedAt - b.enqueuedAt)
    for (const item of due) {
      const id = item.payload.reportId
      if (item.nextAttemptAt > nowMs) {
        queued.push(id)
        continue
      }
      let result: FeedbackSendAttempt
      try {
        result = await send(item.payload)
      } catch {
        result = { ok: false, network: true }
      }
      const outcome = classifyFeedbackSend(result)
      if (outcome === 'sent') {
        sent.push(id)
        await remove(id)
        continue
      }
      if (outcome === 'drop') {
        const why = result.revoked ? 'revoked' : String(result.status ?? 'drop')
        mainLog.info(`[feedback] dropped report ${id} (${why})`)
        dropped.push(id)
        if (!result.revoked) untaken.push(item.payload)
        await remove(id)
        continue
      }
      if (outcome === 'wait') {
        queued.push(id)
        continue
      }
      const attempts = item.attempts + 1
      const delay = clampRetryAfterMs(result.retryAfterMs) ?? backoffForAttempt(attempts)
      await writeItem({ ...item, attempts, nextAttemptAt: nowMs + delay })
      queued.push(id)
    }
    return { sent, queued, dropped, untaken }
  }

  async function pending(id: string): Promise<boolean> {
    if (!FEEDBACK_UUID_V4.test(id)) return false
    try {
      await stat(join(dir, `${id}.bin`))
      return true
    } catch {
      return false
    }
  }

  return {
    enqueue: (payload, nowMs) => turn(() => enqueue(payload, nowMs)),
    drain: (send, nowMs) => turn(() => drain(send, nowMs)),
    pending: (id) => turn(() => pending(id))
  }
}
