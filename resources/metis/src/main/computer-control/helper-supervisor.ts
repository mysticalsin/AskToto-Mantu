/**
 * helper-supervisor.ts: the supervisor above the Accessibility helper port (G39, CAP-24).
 *
 * The port (computer-control.ts) starts the helper on demand and never retries an act. This layer adds the three things
 * the port deliberately leaves out:
 *
 *  1. A bounded restart budget with backoff. Every lost helper (a timeout, a crash, a spawn that fails) is counted. After
 *     a loss the next call waits out a growing backoff, and once more than `maxRestarts` losses fall inside the rolling
 *     window the supervisor stops asking the helper at all: every call is a typed `helper_unavailable` until the window
 *     has passed. A deliberate release (Escape, Stop, sign-out) is not a loss.
 *  2. A durable, content-free receipt (receipt-log.ts) written before every dispatch. No receipt, no act.
 *  3. Reconcile before replay. An act that ended `uncertain` or `unverified` may or may not have happened. The only
 *     way to act again is `replay`, which looks at the screen first and replays at most once, only when the element is
 *     provably unchanged from before the act (a `set-value` still holding its earlier value, a `focus` still unfocused).
 *     An effect that is visible is reported `applied` and never repeated. A press or a select is never replayed: nothing
 *     on the screen can prove that one did not happen. Anything else (target missing, two matches, the element changed
 *     to something unrelated, the helper down) is `unknown` and nothing is sent.
 *
 * The in-memory record of a pending act (a hash of the value, the element's path of roles and labels, its state before)
 * is the only thing that can authorise a replay. It is never written, never logged and dies with the process, a
 * release or a new owner; the durable log is evidence and cannot authorise anything. Application text stays in memory
 * for the length of one reconcile.
 */
import { createHash } from 'node:crypto'
import {
  COMPUTER_LIMITS,
  type ComputerAction,
  type ComputerActResult,
  type ComputerControlStatus,
  type ComputerElement,
  type ComputerSnapshot,
  type ComputerSnapshotResult,
  type ComputerWindowGrant
} from '@shared/computer-control'
import {
  cleanApplicationText,
  computerActEnvelope,
  type ComputerActRequest,
  type ComputerControlPort,
  type ComputerReleaseReason
} from './computer-control'
import type { ComputerReceiptLog, ComputerReconcileVerdict } from './receipt-log'

export interface SupervisorPolicy {
  /** Helper losses tolerated inside `windowMs` before the supervisor stops restarting it. */
  maxRestarts: number
  windowMs: number
  /** Wait after the 1st, 2nd, ... consecutive loss; the last step repeats. */
  backoffMs: readonly number[]
}

/** PROPOSED: three restarts in ten minutes, then a quarter second, a second, four seconds of backoff. */
export const DEFAULT_SUPERVISOR_POLICY: SupervisorPolicy = {
  maxRestarts: 3,
  windowMs: 10 * 60_000,
  backoffMs: [250, 1_000, 4_000]
}

const MAX_PENDING = 32

export type SupervisorHealth = {
  state: 'healthy' | 'backoff' | 'exhausted'
  restartsInWindow: number
  /** When the next call is let through, or null. */
  retryAt: number | null
}

export type ReconcileBasis =
  | 'effect_present'
  | 'unchanged_since_before'
  | 'unproven'
  | 'unknown_act'
  | 'unavailable'
  | 'target_missing'
  | 'ambiguous_target'
  | 'already_replayed'
  | 'value_mismatch'
export interface ReconcileReport {
  verdict: ComputerReconcileVerdict
  basis: ReconcileBasis
}

export interface ReplayRequest {
  /** The confirmed proposal the replay stays inside; the envelope is derived from it for the fresh snapshot. */
  proposalId: string
  /** Required for, and only for, a `set-value`: it must be exactly what the first attempt sent. */
  value?: string
  signal?: AbortSignal
}

export type ReplayOutcome = { replayed: true; result: ComputerActResult } | ({ replayed: false } & ReconcileReport)

export interface SupervisedComputerControl extends ComputerControlPort {
  /** Looks again and says whether an uncertain act took effect. Sends nothing to the application. */
  reconcile(key: string): Promise<ReconcileReport>
  /** Reconciles, then acts once more only when the effect is provably absent. At most once per act. */
  replay(key: string, request: ReplayRequest): Promise<ReplayOutcome>
  health(): SupervisorHealth
}

export interface SupervisorDeps {
  inner: ComputerControlPort
  receipts: ComputerReceiptLog
  now(): number
  /** Closed words only. */
  audit?(event: 'computer.supervisor', metadata: Record<string, string>): void
  policy?: SupervisorPolicy
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

interface Before {
  valueHash: string | null
  focused: boolean
}

interface Pending {
  action: ComputerAction
  grant: ComputerWindowGrant
  /** Roles and labels from the element up to the window root. Memory only. */
  signature: string
  before: Before
  /** Hash of the exact value sent (`set-value`), to hold a replay to the same text. */
  sentValueHash: string | null
  /** Hash of that value as a snapshot would show it, or null when a snapshot could not show it faithfully. */
  visibleValueHash: string | null
  replays: number
}

interface Cached {
  grant: ComputerWindowGrant
  elements: ReadonlyMap<string, { element: ComputerElement; signature: string }>
}

function signatureOf(elements: readonly ComputerElement[], index: number): string {
  const parts: string[] = []
  let at: number | null = index
  for (let depth = 0; at !== null && depth < COMPUTER_LIMITS.maxDepth; depth += 1) {
    const node: ComputerElement | undefined = elements[at]
    if (!node) break
    parts.push(`${node.role}\u0001${node.subrole ?? ''}\u0001${node.label ?? ''}`)
    at = node.parent
  }
  return parts.join('\u0002')
}

const refusedAct = (reason: 'helper_unavailable' | 'receipt_unavailable' | 'replay_blocked'): ComputerActResult => ({
  outcome: 'refused',
  reason,
  attempted: false,
  evidence: 'none',
  readback: null,
  receipt: null
})

/** What a replay needs to be sure of, judged only from the element as the snapshot shows it now. */
export function judgeEffect(
  pending: Pick<Pending, 'action' | 'before' | 'visibleValueHash'>,
  element: ComputerElement
): ReconcileReport {
  const nowHash = element.value === null ? null : sha256(element.value)
  switch (pending.action) {
    case 'set-value':
      if (pending.visibleValueHash === null || nowHash === null) return { verdict: 'unknown', basis: 'unproven' }
      if (nowHash === pending.visibleValueHash) return { verdict: 'applied', basis: 'effect_present' }
      if (pending.before.valueHash !== null && nowHash === pending.before.valueHash) {
        return { verdict: 'not_applied', basis: 'unchanged_since_before' }
      }
      return { verdict: 'unknown', basis: 'unproven' }
    case 'focus':
      if (element.focused) return { verdict: 'applied', basis: 'effect_present' }
      return pending.before.focused
        ? { verdict: 'unknown', basis: 'unproven' }
        : { verdict: 'not_applied', basis: 'unchanged_since_before' }
    case 'press':
    case 'select':
      return { verdict: 'unknown', basis: 'unproven' }
  }
}

export function superviseComputerControl(deps: SupervisorDeps): SupervisedComputerControl {
  const policy = deps.policy ?? DEFAULT_SUPERVISOR_POLICY
  const { inner, receipts } = deps
  let losses: number[] = []
  let streak = 0
  let retryAt: number | null = null
  let cache: Cached | null = null
  /** Bumped by every release. A call captures it on entry and drops what it would write after an await if it moved. */
  let epoch = 0
  const pending = new Map<string, Pending>()

  const audit = (metadata: Record<string, string>): void => {
    try {
      deps.audit?.('computer.supervisor', metadata)
    } catch {
      // Audit is best effort.
    }
  }

  const prune = (): void => {
    const cutoff = deps.now() - policy.windowMs
    losses = losses.filter((at) => at > cutoff)
  }
  const exhausted = (): boolean => {
    prune()
    return losses.length > policy.maxRestarts
  }
  /** True when the helper must not be asked now. */
  const held = (): boolean => {
    if (exhausted()) {
      audit({ held: 'yes', state: 'exhausted' })
      return true
    }
    if (retryAt !== null && deps.now() < retryAt) {
      audit({ held: 'yes', state: 'backoff' })
      return true
    }
    return false
  }
  const lost = (): void => {
    const at = deps.now()
    losses.push(at)
    streak += 1
    const steps = policy.backoffMs
    retryAt = at + (steps[Math.min(streak - 1, steps.length - 1)] ?? 0)
    // Whatever the helper held died with it.
    cache = null
  }
  const answered = (): void => {
    streak = 0
    retryAt = null
  }

  const snapshot = async (grant: ComputerWindowGrant): Promise<ComputerSnapshotResult> => {
    if (held()) return { status: 'refused', reason: 'helper_unavailable' }
    cache = null
    const at = epoch
    const out = await inner.snapshot(grant)
    // Released while the port was answering: the answer belongs to the old grant and touches no health or cache.
    if (epoch !== at) return out
    if (out.status === 'refused') {
      if (out.reason === 'helper_unavailable') lost()
      return out
    }
    answered()
    const elements = new Map<string, { element: ComputerElement; signature: string }>()
    out.snapshot.elements.forEach((element, index) => {
      elements.set(element.token, { element, signature: signatureOf(out.snapshot.elements, index) })
    })
    cache = { grant, elements }
    return out
  }

  const act = async (
    request: ComputerActRequest,
    replayOf: string | null,
    replays: number
  ): Promise<ComputerActResult> => {
    if (held()) return refusedAct('helper_unavailable')
    const key = request.envelope.idempotencyKey
    const at = epoch
    const target = cache?.elements.get(request.token)
    const grant = cache?.grant ?? null
    let began: 'ok' | 'duplicate'
    try {
      began = await receipts.begin({ key, action: request.action, startedAt: deps.now(), replayOf })
    } catch {
      audit({ held: 'no', receipt: 'unavailable' })
      return refusedAct('receipt_unavailable')
    }
    // The key is already on record, here or before a restart: it was dispatched, so it is never sent again as is.
    if (began === 'duplicate') return refusedAct('replay_blocked')
    const dropReceipt = async (): Promise<void> => {
      try {
        await receipts.drop(key)
      } catch {
        // The entry stays `dispatching` and reads back as interrupted: cautious, never wrong.
      }
    }
    // Released while the receipt was being written: nothing was sent, so nothing is sent now.
    if (epoch !== at) {
      await dropReceipt()
      return refusedAct('helper_unavailable')
    }

    const out = await inner.act(request)
    if (!out.attempted) {
      await dropReceipt()
      if (epoch === at && out.reason === 'helper_unavailable') lost()
      return out
    }
    // An answer that lands after a release is evidence for the receipt log only: no health, cache or pending writes.
    if (epoch === at) cache = null
    const settled = out.outcome === 'refused' ? 'failed' : out.outcome
    try {
      await receipts.settle(key, settled, deps.now())
    } catch {
      // See above.
    }
    if (epoch === at) {
      if (out.outcome === 'uncertain') lost()
      else answered()
    }
    if ((out.outcome === 'uncertain' || out.outcome === 'unverified') && target && grant && epoch === at) {
      const sent = request.action === 'set-value' ? (request.value ?? null) : null
      const visible = sent !== null && cleanApplicationText(sent, COMPUTER_LIMITS.maxValueChars) === sent
      pending.set(key, {
        action: request.action,
        grant,
        signature: target.signature,
        before: {
          valueHash: target.element.value === null ? null : sha256(target.element.value),
          focused: target.element.focused
        },
        sentValueHash: sent === null ? null : sha256(sent),
        visibleValueHash: visible && sent !== null ? sha256(sent) : null,
        replays
      })
      if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string)
    }
    return out
  }

  /** Looks at the screen and finds the one element the pending act was aimed at. */
  const observe = async (
    entry: Pending
  ): Promise<
    | { kind: 'found'; element: ComputerElement; snapshot: ComputerSnapshot }
    | { kind: 'none'; basis: 'unavailable' | 'target_missing' | 'ambiguous_target' }
  > => {
    const seen = await snapshot(entry.grant)
    if (seen.status !== 'ok') return { kind: 'none', basis: 'unavailable' }
    const matches = seen.snapshot.elements.filter(
      (_, index) => signatureOf(seen.snapshot.elements, index) === entry.signature
    )
    if (matches.length === 0) return { kind: 'none', basis: 'target_missing' }
    if (matches.length > 1) return { kind: 'none', basis: 'ambiguous_target' }
    return { kind: 'found', element: matches[0] as ComputerElement, snapshot: seen.snapshot }
  }

  const settleVerdict = async (key: string, report: ReconcileReport): Promise<ReconcileReport> => {
    try {
      await receipts.reconciled(key, report.verdict)
    } catch {
      // The verdict is still returned; the log is evidence only.
    }
    audit({ reconcile: report.verdict, basis: report.basis })
    return report
  }

  const reconcileEntry = async (
    key: string,
    entry: Pending
  ): Promise<{
    report: ReconcileReport
    found: Extract<Awaited<ReturnType<typeof observe>>, { kind: 'found' }> | null
  }> => {
    // Nothing on a screen can show that a press or a select did not happen: no need to look.
    if (entry.action === 'press' || entry.action === 'select') {
      return { report: await settleVerdict(key, { verdict: 'unknown', basis: 'unproven' }), found: null }
    }
    const seen = await observe(entry)
    if (seen.kind === 'none') {
      return { report: await settleVerdict(key, { verdict: 'unknown', basis: seen.basis }), found: null }
    }
    return { report: await settleVerdict(key, judgeEffect(entry, seen.element)), found: seen }
  }

  return {
    status: async (): Promise<ComputerControlStatus> => {
      if (held()) return { available: false, reason: 'helper_unavailable' }
      const at = epoch
      const out = await inner.status()
      if (epoch !== at) return out
      if (!out.available && out.reason === 'helper_unavailable') lost()
      else if (out.available) answered()
      return out
    },
    snapshot,
    act: (request) => act(request, null, 0),

    async reconcile(key) {
      const entry = pending.get(key)
      if (!entry) return { verdict: 'unknown', basis: 'unknown_act' }
      return (await reconcileEntry(key, entry)).report
    },

    async replay(key, request) {
      const entry = pending.get(key)
      if (!entry) return { replayed: false, verdict: 'unknown', basis: 'unknown_act' }
      if (entry.replays >= 1) return { replayed: false, verdict: 'unknown', basis: 'already_replayed' }
      if (entry.action === 'set-value') {
        if (request.value === undefined || sha256(request.value) !== entry.sentValueHash) {
          return { replayed: false, verdict: 'unknown', basis: 'value_mismatch' }
        }
      } else if (request.value !== undefined) {
        return { replayed: false, verdict: 'unknown', basis: 'value_mismatch' }
      }
      const at = epoch
      const { report, found } = await reconcileEntry(key, entry)
      if (epoch !== at) return { replayed: false, verdict: 'unknown', basis: 'unknown_act' }
      if (report.verdict !== 'not_applied' || !found) return { replayed: false, ...report }
      // Spent before the dispatch, so a crash mid-replay cannot leave a second one available.
      entry.replays += 1
      const wire = {
        token: found.element.token,
        action: entry.action,
        ...(request.value === undefined ? {} : { value: request.value })
      }
      const envelope = computerActEnvelope(request.proposalId, found.snapshot, wire)
      const result = await act({ ...wire, envelope, signal: request.signal }, key, entry.replays)
      if (result.attempted) {
        try {
          await receipts.replayedBy(key, envelope.idempotencyKey)
        } catch {
          // Evidence only.
        }
      }
      return { replayed: true, result }
    },

    health() {
      prune()
      const state = exhausted() ? 'exhausted' : retryAt !== null && deps.now() < retryAt ? 'backoff' : 'healthy'
      return {
        state,
        restartsInWindow: losses.length,
        retryAt: state === 'healthy' ? null : state === 'backoff' ? retryAt : null
      }
    },

    release(reason: ComputerReleaseReason) {
      epoch += 1
      cache = null
      pending.clear()
      inner.release(reason)
    }
  }
}
