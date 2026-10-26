/**
 * computer-control.ts: the typed main-side port to the Métis-owned Accessibility helper (G38, CAP-24, D-20 option B).
 *
 * What it offers: `snapshot` of the window the owner granted, `act` on one element by token (press, focus, set-value,
 * select; one per call), a truthful readback, and `release`. What it deliberately does not contain: any loop that
 * chooses actions (G42), any restart or replay policy (G39), any focus or Escape handling (G40). Those sit above it.
 *
 * Rules this port keeps, each with a test:
 *  - Only a snapshot is read-only. Every act is a confirmed effect: it must carry the ActionGuard envelope for exactly
 *    this act on exactly this snapshot (argsHash binds token, action, value, window and revision), an idempotency key
 *    that was not already dispatched, and a live (not aborted) step.
 *  - Tokens are opaque and per snapshot. A newer snapshot, a replaced helper, a release or any attempted act makes them
 *    stale, and a stale token is a typed refusal with nothing sent. An Accessibility reference never leaves the helper.
 *  - `verified` is a claim the port derives itself from the readback (the value hash it computes from its own request,
 *    the focused or selected state, an observed change for a press), never the helper's say-so. A timeout or a vanished
 *    helper mid-act is `uncertain` and never retried here.
 *  - Nothing runs while a meeting records, and Métis itself and credential prompts are never driven.
 *  - Application text (labels, values) is data: re-cleaned here, never logged, never in a receipt or an audit line.
 *  - No import from capture, ASR or transcript code: the helper stays out of the meeting-capture path.
 */
import { createHash } from 'node:crypto'
import {
  COMPUTER_LIMITS,
  type ComputerAction,
  type ComputerActResult,
  type ComputerControlStatus,
  type ComputerElement,
  type ComputerEvidence,
  type ComputerRefusalReason,
  type ComputerSnapshotResult,
  type ComputerWindowGrant
} from '@shared/computer-control'
import type { DesktopActionReceipt } from '@shared/desktop-actions'
import { actionDigest, actionIdempotencyKey, isArgsHash, type ActionEnvelope } from '../action-guard'
import type { JsonLineHelperHost } from '../infra/process/json-line-helper-host'
import { axRequestLine, parseAxReply, type AxReadback, type AxRequest } from './ax-protocol'

const HELLO_TIMEOUT_MS = 3_000
const SNAPSHOT_TIMEOUT_MS = 5_000
const ACT_TIMEOUT_MS = 8_000
const MAX_DISPATCHED_KEYS = 256
const BUNDLE_ID = /^[A-Za-z0-9._-]{1,160}$/
/** Never driven, whatever the grant says. The helper keeps the same list; this one refuses before spawning anything. */
const DENIED_BUNDLE_PREFIXES: readonly string[] = ['com.mantu.asktoto']
/** Terminals (the helper's `axTerminalBundleIds`) plus credential apps, password managers and script tools. */
export const DENIED_COMPUTER_BUNDLE_IDS: readonly string[] = [
  'com.apple.keychainaccess',
  'com.apple.SecurityAgent',
  'com.apple.loginwindow',
  'com.apple.Passwords',
  'com.apple.systempreferences',
  'com.1password.1password',
  'com.agilebits.onepassword7',
  'com.agilebits.onepassword-osx',
  'com.agilebits.onepassword4',
  'com.bitwarden.desktop',
  'com.dashlane.Dashlane',
  'com.dashlane.dashlanephonefinal',
  'com.lastpass.LastPass',
  'com.lastpass.lastpassmacdesktop',
  'org.keepassxc.keepassxc',
  'io.enpass.mac',
  'com.apple.ScriptEditor2',
  'com.apple.Automator',
  'com.apple.ActivityMonitor',
  'com.apple.Terminal',
  'com.googlecode.iterm2',
  'net.kovidgoyal.kitty',
  'com.github.wez.wezterm',
  'io.alacritty',
  'org.alacritty',
  'dev.warp.Warp-Stable',
  'dev.warp.Warp',
  'com.mitchellh.ghostty',
  'co.zeit.hyper',
  'org.tabby',
  'com.raphaelamorim.rio',
  'com.cmuxterm.app',
  'net.sourceforge.iTerm'
]
const DENIED_BUNDLE_IDS: ReadonlySet<string> = new Set(DENIED_COMPUTER_BUNDLE_IDS)

export type ComputerReleaseReason = 'escape' | 'stop' | 'sign-out' | 'lock' | 'quit'

export interface ComputerControlDeps {
  platform: NodeJS.Platform
  host: JsonLineHelperHost
  isRecordingMeeting(): boolean
  /** Closed words only. Never application text, a token, an identifier or a hash. */
  audit?(event: 'computer.snapshot' | 'computer.act', metadata: Record<string, string>): void
}

export interface ComputerActRequest {
  token: string
  action: ComputerAction
  /** Required for, and only for, set-value. */
  value?: string
  /** What main derived for this dispatch from the confirmed proposal (`computerActEnvelope`). */
  envelope: ActionEnvelope
  /** The step lease's signal. An aborted signal means nothing is sent. */
  signal?: AbortSignal
}

export interface ComputerControlPort {
  /** Read-only and never prompts. */
  status(): Promise<ComputerControlStatus>
  /** Read-only. Invalidates every earlier token, even when it is refused. */
  snapshot(grant: ComputerWindowGrant): Promise<ComputerSnapshotResult>
  /** One confirmed action on one element of the latest snapshot. */
  act(request: ComputerActRequest): Promise<ComputerActResult>
  /** Escape, Stop, sign-out, lock, quit: end the helper (every token dies), refuse whatever was queued. Idempotent. */
  release(reason: ComputerReleaseReason): void
}

/** The digest an approval binds: this token, this action and value, in this window at this snapshot revision. */
export function computerActArgsHash(
  binding: { windowId: string; revision: number },
  request: { token: string; action: ComputerAction; value?: string }
): string {
  return actionDigest({
    kind: 'computer.act',
    windowId: binding.windowId,
    revision: binding.revision,
    token: request.token,
    action: request.action,
    value: request.value ?? null
  })
}

export function computerActEnvelope(
  proposalId: string,
  binding: { windowId: string; revision: number },
  request: { token: string; action: ComputerAction; value?: string }
): ActionEnvelope {
  const argsHash = computerActArgsHash(binding, request)
  return { argsHash, idempotencyKey: actionIdempotencyKey(proposalId, argsHash) }
}

/** Clips to `max` UTF-16 units, drops control and bidi-override characters and folds line breaks into one space. */
export function cleanApplicationText(text: string, max: number): string {
  let out = ''
  let lastSpace = true
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    let piece = char
    if ([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029, 0x20].includes(code)) {
      if (lastSpace) continue
      piece = ' '
      lastSpace = true
    } else if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      continue
    } else {
      lastSpace = false
    }
    if (out.length + piece.length > max) break
    out += piece
  }
  return out.trimEnd()
}

/** Métis itself and credential or security prompts: never driven, whatever a plan or a grant says. */
export function isDeniedComputerApp(bundleId: string): boolean {
  return DENIED_BUNDLE_IDS.has(bundleId) || DENIED_BUNDLE_PREFIXES.some((prefix) => bundleId.startsWith(prefix))
}

interface Latest {
  generation: number
  pid: number
  processStartMs: number
  windowId: string
  revision: number
  elements: ReadonlyMap<string, ComputerElement>
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

function refusedAct(reason: ComputerRefusalReason): ComputerActResult {
  return { outcome: 'refused', reason, attempted: false, evidence: 'none', readback: null, receipt: null }
}

/** The outcome is derived here from the readback and the port's own request, not taken from the helper's claim. */
function judge(
  action: ComputerAction,
  value: string | undefined,
  readback: AxReadback
): { verified: boolean; evidence: ComputerEvidence } {
  if (!readback.exists) return { verified: false, evidence: 'none' }
  switch (action) {
    case 'set-value':
      return value !== undefined && readback.valueHash === sha256(value)
        ? { verified: true, evidence: 'value_match' }
        : { verified: false, evidence: 'none' }
    case 'focus':
      return readback.focused ? { verified: true, evidence: 'focus_match' } : { verified: false, evidence: 'none' }
    case 'select':
      return readback.selected === true
        ? { verified: true, evidence: 'selected_match' }
        : { verified: false, evidence: 'none' }
    case 'press':
      return readback.stateChanged
        ? { verified: true, evidence: 'state_changed' }
        : { verified: false, evidence: 'none' }
  }
}

export function createComputerControl(deps: ComputerControlDeps): ComputerControlPort {
  let latest: Latest | null = null
  let epoch = 0
  let chain: Promise<unknown> = Promise.resolve()
  let counter = 0
  const dispatched = new Set<string>()

  // Literal event names at each call, so the audit-coverage contract can see them. Best effort: audit never throws.
  const auditSnapshot = (metadata: Record<string, string>): void => {
    try {
      deps.audit?.('computer.snapshot', metadata)
    } catch {
      // Audit is best effort.
    }
  }
  const auditAct = (metadata: Record<string, string>): void => {
    try {
      deps.audit?.('computer.act', metadata)
    } catch {
      // Audit is best effort.
    }
  }
  const nextId = (): string => `c${((counter += 1)).toString(36)}`
  const supported = deps.platform === 'darwin'

  /** One request in flight at a time; a request queued before a release is refused when its turn comes. */
  const enqueue = <T>(run: (startedEpoch: number) => Promise<T>, released: T): Promise<T> => {
    const queuedEpoch = epoch
    const task = chain.then(() => (epoch !== queuedEpoch ? released : run(queuedEpoch)))
    chain = task.catch(() => undefined)
    return task
  }

  const untrusted = (): void => {
    latest = null
    deps.host.stop()
  }

  return {
    status() {
      if (!supported) return Promise.resolve({ available: false, reason: 'unsupported_platform' })
      return enqueue<ComputerControlStatus>(
        async () => {
          const id = nextId()
          const sent = await deps.host.send(axRequestLine({ id, op: 'hello' }), HELLO_TIMEOUT_MS)
          if (sent.kind === 'unavailable') return { available: false, reason: 'helper_unavailable' }
          const parsed = sent.kind === 'reply' ? parseAxReply(sent.line, 'hello', id) : null
          if (parsed?.op !== 'hello') {
            if (sent.kind === 'reply') untrusted()
            return { available: false, reason: 'helper_unavailable' }
          }
          return {
            available: true,
            accessibility: parsed.trusted ? 'granted' : 'denied',
            secureInput: parsed.secureInput
          }
        },
        { available: false, reason: 'helper_unavailable' }
      )
    },

    snapshot(grant) {
      const refuse = (reason: ComputerRefusalReason): ComputerSnapshotResult => {
        auditSnapshot({ outcome: 'refused', reason })
        return { status: 'refused', reason }
      }
      if (!supported) return Promise.resolve(refuse('unsupported_platform'))
      if (!BUNDLE_ID.test(grant.bundleId) || !Number.isSafeInteger(grant.pid) || grant.pid <= 0) {
        return Promise.resolve(refuse('invalid_request'))
      }
      if (isDeniedComputerApp(grant.bundleId)) return Promise.resolve(refuse('denied_app'))
      return enqueue<ComputerSnapshotResult>(
        async (startedEpoch) => {
          if (deps.isRecordingMeeting()) return refuse('meeting_active')
          // A newer look replaces every token of the older one, whether or not it succeeds.
          latest = null
          const id = nextId()
          const request: AxRequest = { id, op: 'snapshot', bundleId: grant.bundleId, pid: grant.pid }
          const sent = await deps.host.send(axRequestLine(request), SNAPSHOT_TIMEOUT_MS)
          if (epoch !== startedEpoch) return refuse('released')
          if (sent.kind !== 'reply') return refuse('helper_unavailable')
          const parsed = parseAxReply(sent.line, 'snapshot', id)
          if (parsed?.op !== 'snapshot') {
            untrusted()
            return refuse('helper_unavailable')
          }
          if (parsed.status === 'refused') return refuse(parsed.reason)
          if (parsed.pid !== grant.pid || parsed.bundleId !== grant.bundleId) {
            untrusted()
            return refuse('helper_unavailable')
          }
          const elements: ComputerElement[] = parsed.nodes.map((node) => ({
            token: node.token,
            parent: node.parent,
            role: cleanApplicationText(node.role, 80),
            subrole: node.subrole === null ? null : cleanApplicationText(node.subrole, 80),
            label: node.label === null ? null : cleanApplicationText(node.label, COMPUTER_LIMITS.maxLabelChars) || null,
            value: node.value === null ? null : cleanApplicationText(node.value, COMPUTER_LIMITS.maxValueChars),
            enabled: node.enabled,
            focused: node.focused,
            secure: node.secure,
            frame: node.frame,
            actions: node.actions
          }))
          latest = {
            generation: deps.host.generation,
            pid: parsed.pid,
            processStartMs: parsed.processStartMs,
            windowId: parsed.windowId,
            revision: parsed.revision,
            elements: new Map(elements.map((element) => [element.token, element]))
          }
          auditSnapshot({
            outcome: 'ok',
            elements: String(elements.length),
            truncated: parsed.truncated ? 'yes' : 'no'
          })
          return {
            status: 'ok',
            snapshot: {
              pid: parsed.pid,
              bundleId: parsed.bundleId,
              windowId: parsed.windowId,
              revision: parsed.revision,
              truncated: parsed.truncated,
              secureInput: parsed.secureInput,
              elements
            }
          }
        },
        { status: 'refused', reason: 'released' }
      )
    },

    act(request) {
      const refuse = (reason: ComputerRefusalReason): ComputerActResult => {
        auditAct({ action: request.action, outcome: 'refused', reason })
        return refusedAct(reason)
      }
      if (!supported) return Promise.resolve(refuse('unsupported_platform'))
      return enqueue<ComputerActResult>(async () => {
        if (deps.isRecordingMeeting()) return refuse('meeting_active')
        if (request.signal?.aborted) return refuse('cancelled')
        // Shape: a value belongs to set-value and to nothing else.
        if (request.action === 'set-value') {
          if (typeof request.value !== 'string') return refuse('invalid_request')
          if (request.value.length > COMPUTER_LIMITS.maxSetValueChars) return refuse('value_too_large')
        } else if (request.value !== undefined) {
          return refuse('invalid_request')
        }
        // Staleness: the token must belong to the live snapshot of the live helper.
        const current = latest
        if (current && current.generation !== deps.host.generation) latest = null
        const element = latest?.elements.get(request.token)
        if (!current || !latest || !element) return refuse('stale_token')
        // Confirmation: the approval binds exactly this act on exactly this snapshot.
        if (
          !isArgsHash(request.envelope.argsHash) ||
          !isArgsHash(request.envelope.idempotencyKey) ||
          request.envelope.argsHash !== computerActArgsHash(current, request)
        ) {
          return refuse('not_confirmed')
        }
        if (dispatched.has(request.envelope.idempotencyKey)) return refuse('replay_blocked')
        // The element, as the helper would judge it. The helper repeats every one of these checks.
        if (element.secure) return refuse('secure_field')
        if (!element.enabled) return refuse('not_enabled')
        if (!element.actions.includes(request.action)) return refuse('unsupported_action')

        dispatched.add(request.envelope.idempotencyKey)
        if (dispatched.size > MAX_DISPATCHED_KEYS) dispatched.delete(dispatched.values().next().value as string)
        const id = nextId()
        const wire: AxRequest = {
          id,
          op: 'act',
          pid: current.pid,
          processStartMs: current.processStartMs,
          windowId: current.windowId,
          revision: current.revision,
          token: request.token,
          action: request.action,
          ...(request.action === 'set-value' ? { value: request.value } : {})
        }
        const sent = await deps.host.send(axRequestLine(wire), ACT_TIMEOUT_MS)
        // Whatever happens next, the screen may have changed: the next act needs a fresh look.
        latest = null
        const uncertain = (): ComputerActResult => {
          auditAct({ action: request.action, outcome: 'uncertain' })
          return {
            outcome: 'uncertain',
            reason: null,
            attempted: true,
            evidence: 'none',
            readback: null,
            receipt: null
          }
        }
        if (sent.kind === 'unavailable') {
          // Never written: nothing happened, and the key was not spent.
          dispatched.delete(request.envelope.idempotencyKey)
          return refuse('helper_unavailable')
        }
        if (sent.kind !== 'reply') return uncertain()
        const parsed = parseAxReply(sent.line, 'act', id)
        if (parsed?.op !== 'act') {
          untrusted()
          return uncertain()
        }
        if (parsed.status === 'refused') {
          // The helper refused before touching anything, so the key was not spent.
          dispatched.delete(request.envelope.idempotencyKey)
          return refuse(parsed.reason)
        }
        const readback = parsed.readback
        if (parsed.status === 'failed') {
          auditAct({ action: request.action, outcome: 'failed' })
          return { outcome: 'failed', reason: null, attempted: true, evidence: 'none', readback, receipt: null }
        }
        const { verified, evidence } = judge(request.action, request.value, readback)
        if (!verified) {
          auditAct({ action: request.action, outcome: 'unverified' })
          return { outcome: 'unverified', reason: null, attempted: true, evidence: 'none', readback, receipt: null }
        }
        const receipt: DesktopActionReceipt = {
          idempotencyKey: request.envelope.idempotencyKey,
          argsHash: request.envelope.argsHash,
          observation: `${request.action} on ${cleanApplicationText(element.role, 80)}: ${evidence}`
        }
        auditAct({ action: request.action, outcome: 'verified', evidence })
        return { outcome: 'verified', reason: null, attempted: true, evidence, readback, receipt }
      }, refusedAct('released'))
    },

    release() {
      epoch += 1
      latest = null
      deps.host.stop()
    }
  }
}
