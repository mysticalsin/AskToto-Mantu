/**
 * Durable offline outbox for Operator ingest (PLAN.md section 3). Ask/CRM/rating sends that fail on
 * network error, a 5xx, or a 429 are appended here instead of dropped, and drained on the next
 * heartbeat tick with bounded backoff. Heartbeats themselves are never queued (they're periodic
 * anyway), and neither is `/v1/use` (a live proxy call, not a durable event).
 *
 * File I/O (loadQueueState/saveQueueState/enqueueOperatorItem/drainOperatorQueue) is impure and talks
 * to `<userDataDir>/operator-queue.json`. Drains share one chain so two callers cannot send the same
 * item. Each send re-reads the file and writes only that item's outcome, so an enqueue or purge during
 * the send is not overwritten. A re-read that cannot parse the file does not save over it. Every state
 * transition (addItem, dueItems, markSucceeded, markFailed,
 * consumeDropped, backoffForAttempt) is a pure function over QueueState so the scheduling logic is
 * testable without touching disk.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { mainLog } from './logger'

export const OPERATOR_QUEUE_FILE = 'operator-queue.json'
export const OPERATOR_QUEUE_MAX_ITEMS = 500
/** Never queue these: heartbeats are periodic on their own, and /v1/use is a live proxy call. */
export const OPERATOR_QUEUE_BLOCKED_PATHS: ReadonlySet<string> = new Set(['/v1/heartbeat', '/v1/use', '/v1/ask'])

/** Zero-config reporting: events recorded before the device is enrolled wait here for a credential. */
export const OPERATOR_PREENROL_MAX_ITEMS = 200
export const OPERATOR_PREENROL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

const BACKOFF_SCHEDULE_MS = [60_000, 5 * 60_000, 15 * 60_000] as const
const BACKOFF_CAP_MS = 60 * 60_000

export interface QueueItem {
  /** Internal queue id (never the ask id — an ask body keeps its own `id`/`ts` for Worker-side dedup). */
  id: string
  path: string
  body: Record<string, unknown>
  enqueuedAt: number
  attempts: number
  nextAttemptAt: number
  /** Recorded before enrolment: waits for a credential with no backoff and no attempts spent. The flag is
   *  cleared on the first real send attempt, so it only ever describes the waiting phase. */
  preEnrol?: true
}

export interface QueueState {
  items: QueueItem[]
  /** Items dropped for exceeding the cap since the last time a report consumed this counter. */
  droppedSinceReport: number
}

export interface QueueDrainReport {
  queued: number
  dropped: number
}

export type QueueSendResult = { ok: boolean; status?: number; retryAfterMs?: number }
export type QueueSender = (path: string, body: Record<string, unknown>) => Promise<QueueSendResult>

export function emptyQueueState(): QueueState {
  return { items: [], droppedSinceReport: 0 }
}

/** 1 min, 5 min, 15 min, then capped at 1 h. `attempts` is the count of PRIOR failed attempts. */
export function backoffForAttempt(attempts: number): number {
  if (attempts < 0) return BACKOFF_SCHEDULE_MS[0]
  if (attempts < BACKOFF_SCHEDULE_MS.length) return BACKOFF_SCHEDULE_MS[attempts]
  return BACKOFF_CAP_MS
}

/** Append one item, honouring an explicit Worker-supplied retryAfterMs for the first attempt. Caps the
 *  queue at OPERATOR_QUEUE_MAX_ITEMS by dropping the OLDEST item, counting each drop. */
export function addItem(
  state: QueueState,
  item: Pick<QueueItem, 'id' | 'path' | 'body' | 'enqueuedAt'>,
  now: number,
  opts?: { retryAfterMs?: number }
): QueueState {
  const nextAttemptAt = now + (opts?.retryAfterMs ?? backoffForAttempt(0))
  const items = [...state.items, { ...item, attempts: 0, nextAttemptAt }]
  let droppedSinceReport = state.droppedSinceReport
  while (items.length > OPERATOR_QUEUE_MAX_ITEMS) {
    items.shift()
    droppedSinceReport += 1
  }
  return { items, droppedSinceReport }
}

/** Pre-enrolment events are bounded harder than the retry queue: at most 200 and at most 7 days old. The
 *  oldest go first and are counted so the first heartbeat after enrolment reports the loss. Retry items are
 *  never evicted to make room for them. The 500-item total cap still applies. */
export function addPreEnrolItem(
  state: QueueState,
  item: Pick<QueueItem, 'id' | 'path' | 'body' | 'enqueuedAt'>,
  now: number
): QueueState {
  const next = addItem(state, item, now)
  const items = next.items.map((i) => (i.id === item.id ? { ...i, preEnrol: true as const, nextAttemptAt: now } : i))
  return prunePreEnrolItems({ items, droppedSinceReport: next.droppedSinceReport }, now)
}

/** Apply the 7 day and 200 item bounds to the waiting items only. */
export function prunePreEnrolItems(state: QueueState, now: number): QueueState {
  let dropped = state.droppedSinceReport
  const cutoff = now - OPERATOR_PREENROL_MAX_AGE_MS
  let waiting = state.items.filter((i) => i.preEnrol === true && i.enqueuedAt >= cutoff).length
  const items = state.items.filter((i) => {
    if (i.preEnrol !== true) return true
    const drop = i.enqueuedAt < cutoff || waiting > OPERATOR_PREENROL_MAX_ITEMS
    if (!drop) return true
    if (i.enqueuedAt >= cutoff) waiting -= 1
    dropped += 1
    return false
  })
  return dropped === state.droppedSinceReport ? state : { items, droppedSinceReport: dropped }
}

export function dueItems(state: QueueState, now: number): QueueItem[] {
  return state.items.filter((i) => i.nextAttemptAt <= now)
}

export function markSucceeded(state: QueueState, itemId: string): QueueState {
  return { ...state, items: state.items.filter((i) => i.id !== itemId) }
}

/** Failure reschedules with the backoff for the NEW attempt count, or the Worker's retryAfterMs (e.g.
 *  a 429) when one was given — a real server-declared window always outranks the local guess. */
export function markFailed(
  state: QueueState,
  itemId: string,
  now: number,
  opts?: { retryAfterMs?: number }
): QueueState {
  return {
    ...state,
    items: state.items.map((i) => {
      if (i.id !== itemId) return i
      const attempts = i.attempts + 1
      const { preEnrol: _waiting, ...rest } = i
      return { ...rest, attempts, nextAttemptAt: now + (opts?.retryAfterMs ?? backoffForAttempt(attempts)) }
    })
  }
}

/** Read and reset the dropped counter in one step, so each heartbeat reports drops exactly once. */
export function consumeDropped(state: QueueState): { dropped: number; state: QueueState } {
  if (state.droppedSinceReport === 0) return { dropped: 0, state }
  return { dropped: state.droppedSinceReport, state: { ...state, droppedSinceReport: 0 } }
}

const QueueItemSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  body: z.record(z.string(), z.unknown()),
  enqueuedAt: z.number(),
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.number(),
  preEnrol: z.literal(true).optional()
})
const QueueStateSchema = z.object({
  items: z.array(QueueItemSchema),
  droppedSinceReport: z.number().int().nonnegative()
})

export function queueFilePath(userDataDir: string): string {
  return join(userDataDir, OPERATOR_QUEUE_FILE)
}

type QueueRead =
  | { ok: true; state: QueueState }
  | { ok: false; reason: 'corrupt' }
  | { ok: false; reason: 'io'; error: unknown }

/** Missing file is an empty queue. Corrupt JSON and I/O errors stay distinguishable so a drain can
 *  refuse to overwrite bytes it could not read. */
function readQueueFile(userDataDir: string): QueueRead {
  const p = queueFilePath(userDataDir)
  try {
    if (!existsSync(p)) return { ok: true, state: emptyQueueState() }
    const parsed = QueueStateSchema.safeParse(JSON.parse(readFileSync(p, 'utf8')))
    if (!parsed.success) return { ok: false, reason: 'corrupt' }
    return { ok: true, state: parsed.data }
  } catch (error) {
    return { ok: false, reason: 'io', error }
  }
}

/** Corrupt or unreadable file: warn and start empty. Never throws. */
export function loadQueueState(userDataDir: string): QueueState {
  const read = readQueueFile(userDataDir)
  if (read.ok) return read.state
  if (read.reason === 'corrupt') {
    mainLog.warn('[operator-queue] corrupt queue file, starting empty')
  } else {
    mainLog.warn('[operator-queue] failed to read queue file, starting empty:', read.error)
  }
  return emptyQueueState()
}

/** Atomic write: tmp file then rename, mirroring the tmp+rename pattern used elsewhere in main/store.ts.
 *  Best-effort: a write failure is logged, never thrown (a lost heartbeat tick must not crash the app). */
export function saveQueueState(userDataDir: string, state: QueueState): void {
  const p = queueFilePath(userDataDir)
  const tmp = `${p}.tmp`
  try {
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 })
    renameSync(tmp, p)
  } catch (e) {
    mainLog.warn('[operator-queue] failed to persist queue file:', e)
    try {
      if (existsSync(tmp)) rmSync(tmp)
    } catch {
      /* best-effort cleanup only */
    }
  }
}

/** One drain at a time. The next queued drain starts in the same turn the previous one settles, before
 *  that drain's callers resume. A drain with nothing to send resolves before this function returns.
 *  Enqueues stay synchronous: the in-flight send is awaiting them, and the drain re-reads after it. */
interface DrainJob {
  run: () => unknown
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

const drainJobs: DrainJob[] = []
let drainPumping = false
/** Bumped by every purge. A drain that sees a newer value stops without writing. */
let purgeGeneration = 0

function isThenable(value: unknown): value is Promise<unknown> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'
}

function driveDrains(): void {
  while (drainJobs.length > 0) {
    const job = drainJobs.shift()
    if (!job) break
    let out: unknown
    try {
      out = job.run()
    } catch (error) {
      job.reject(error)
      continue
    }
    if (isThenable(out)) {
      void out.then(
        (value) => {
          job.resolve(value)
          driveDrains()
        },
        (error: unknown) => {
          job.reject(error)
          driveDrains()
        }
      )
      return
    }
    job.resolve(out)
  }
  drainPumping = false
  if (drainJobs.length > 0) {
    drainPumping = true
    driveDrains()
  }
}

function runSerialized<T>(fn: () => T | Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    drainJobs.push({
      run: fn,
      resolve: (value) => resolve(value as T),
      reject
    })
    if (!drainPumping) {
      drainPumping = true
      driveDrains()
    }
  })
}

function writeQueue(userDataDir: string, state: QueueState, purgeAtStart: number, allowed?: () => boolean): boolean {
  if (purgeGeneration !== purgeAtStart) return false
  if (allowed && !allowed()) return false
  if (purgeGeneration !== purgeAtStart) return false
  saveQueueState(userDataDir, state)
  return true
}

/** Enqueue one failed send. Refuses heartbeat/use paths outright (belt-and-suspenders — callers should
 *  never offer them, but a durable outbox must not silently start accepting them from a future call site). */
export function enqueueOperatorItem(
  userDataDir: string,
  item: { path: string; body: Record<string, unknown> },
  opts?: { retryAfterMs?: number },
  now: number = Date.now()
): void {
  if (OPERATOR_QUEUE_BLOCKED_PATHS.has(item.path)) return
  const state = loadQueueState(userDataDir)
  const next = addItem(state, { id: randomUUID(), path: item.path, body: item.body, enqueuedAt: now }, now, opts)
  saveQueueState(userDataDir, next)
}

/** Queue one event before the device is enrolled. Same path rules as enqueueOperatorItem. */
export function enqueuePreEnrolItem(
  userDataDir: string,
  item: { path: string; body: Record<string, unknown> },
  now: number = Date.now()
): void {
  if (OPERATOR_QUEUE_BLOCKED_PATHS.has(item.path)) return
  const state = loadQueueState(userDataDir)
  saveQueueState(
    userDataDir,
    addPreEnrolItem(state, { id: randomUUID(), path: item.path, body: item.body, enqueuedAt: now }, now)
  )
}

/** Drop everything: the kill switch, a revoked seat and an admin licence clear all end reporting. */
export function purgeOperatorQueue(userDataDir: string): void {
  purgeGeneration += 1
  saveQueueState(userDataDir, emptyQueueState())
}

function stoppedReport(userDataDir: string): QueueDrainReport {
  return { queued: loadQueueState(userDataDir).items.length, dropped: 0 }
}

/** Send every due item in enqueue order via `send`, update backoff/removal per outcome, persist, and
 *  report the resulting queue depth plus items dropped for cap overflow since the last report.
 *  `allowed`, when given, is checked before each send and before each save. */
export function drainOperatorQueue(
  userDataDir: string,
  now: number,
  send: QueueSender,
  allowed?: () => boolean
): Promise<QueueDrainReport> {
  return runSerialized(() => drainOperatorQueueBody(userDataDir, now, send, allowed))
}

function drainOperatorQueueBody(
  userDataDir: string,
  now: number,
  send: QueueSender,
  allowed?: () => boolean
): QueueDrainReport | Promise<QueueDrainReport> {
  const purgeAtStart = purgeGeneration
  const attempted = new Set<string>()
  let sawReadable = false
  const blocked = (): boolean => purgeGeneration !== purgeAtStart || (allowed !== undefined && !allowed())

  const finish = (result: QueueSendResult, id: string): QueueDrainReport | Promise<QueueDrainReport> => {
    if (blocked()) return stoppedReport(userDataDir)
    const fresh = readQueueFile(userDataDir)
    if (!fresh.ok) return stoppedReport(userDataDir)
    const updated = result.ok
      ? markSucceeded(fresh.state, id)
      : markFailed(fresh.state, id, now, { retryAfterMs: result.retryAfterMs })
    if (!writeQueue(userDataDir, updated, purgeAtStart, allowed)) return stoppedReport(userDataDir)
    return takeNext()
  }

  function takeNext(): QueueDrainReport | Promise<QueueDrainReport> {
    if (blocked()) return stoppedReport(userDataDir)
    const read = readQueueFile(userDataDir)
    if (!read.ok) {
      if (sawReadable) return stoppedReport(userDataDir)
      const empty = loadQueueState(userDataDir)
      if (!writeQueue(userDataDir, empty, purgeAtStart, allowed)) return stoppedReport(userDataDir)
      return { queued: 0, dropped: 0 }
    }
    sawReadable = true
    const loaded = read.state
    const pruned = prunePreEnrolItems(loaded, now)
    if (pruned !== loaded && !writeQueue(userDataDir, pruned, purgeAtStart, allowed)) return stoppedReport(userDataDir)
    const next = dueItems(pruned, now)
      .filter((item) => !attempted.has(item.id))
      .sort((a, b) => a.enqueuedAt - b.enqueuedAt)[0]
    if (!next) {
      const again = readQueueFile(userDataDir)
      if (!again.ok) return stoppedReport(userDataDir)
      const fresh = prunePreEnrolItems(again.state, now)
      const consumed = consumeDropped(fresh)
      if (!writeQueue(userDataDir, consumed.state, purgeAtStart, allowed)) return stoppedReport(userDataDir)
      return { queued: consumed.state.items.length, dropped: consumed.dropped }
    }
    attempted.add(next.id)
    if (blocked()) return stoppedReport(userDataDir)
    let pending: Promise<QueueSendResult>
    try {
      pending = Promise.resolve(send(next.path, next.body))
    } catch {
      pending = Promise.resolve({ ok: false })
    }
    return pending.then(
      (result) => finish(result, next.id),
      () => finish({ ok: false }, next.id)
    )
  }

  return takeNext()
}
