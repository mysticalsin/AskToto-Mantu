/**
 * macOS dictation ports (G23): the typed adapter between a dictation session (G22) and the metis-mac-helper
 * `ax-focus-snapshot` / `ax-insert` commands.
 *
 * - `captureTarget` turns one focused-field snapshot into the guard's `DictationTarget`. The field's text never
 *   crosses: the target carries its SHA-256, its length and the selection, which is exactly what the helper
 *   compares again at the moment of the write (compare-and-insert). Nothing about the field is kept here, so there
 *   is no stale state to trust.
 * - `insert` hands the helper the guard's one-use request. The helper re-resolves the focused field, refuses a secure
 *   field always and anything that no longer matches, writes through Accessibility (a paste only when Accessibility
 *   refused the write; terminals are paste-only, inert, never a Return) and reads the value back.
 *
 * Outcomes are `inserted_verified`, `inserted_unverified` and `refused(secure_field | target_changed | permission |
 * unsupported)`. Only a verified readback may become a guard receipt. Audit metadata never carries text.
 */
import { createHash } from 'node:crypto'
import { pasteInsteadForApp } from '@shared/dictation-app-rules'
import type { DictationInsertRequest, DictationTarget } from '../desktop-contract'
import {
  macAxHelperClient,
  type AxFocusSnapshot,
  type AxHelperClient,
  type AxInsertResult,
  type AxRefusalReason
} from '../../mac-ax-helper'
import { macHelperPresent } from '../../mac-helper'
import { createDeliveryStrategyMemory, type DeliveryStrategyMemory } from './delivery-memory'
import { createSelfDictationPorts, isSelfDictationTarget, type SelfDictationTargetPorts } from './dictation-self-target'
import type {
  DictationHostPorts,
  DictationInsertionPort,
  DictationInsertionResult,
  DictationTargetObservation,
  DictationTargetSource
} from './dictation-ports'

export type MacInsertOutcome =
  | { readonly kind: 'inserted_verified'; readonly method: 'ax' | 'paste' }
  | { readonly kind: 'inserted_unverified'; readonly method: 'ax' | 'paste' }
  | { readonly kind: 'refused'; readonly reason: 'secure_field' | 'target_changed' | 'permission' | 'unsupported' }

/** Metadata only: an enum outcome, a method, flags and a length. Never the text, a hash of it, an app or a field. */
export interface MacInsertAudit {
  readonly outcome: MacInsertOutcome['kind']
  readonly reason?: string
  readonly method?: 'ax' | 'paste'
  readonly terminal: boolean
  readonly sanitized: boolean
  readonly textLength: number
  readonly clipboard: AxInsertResult['clipboard']
}

export interface MacDictationPortsDeps {
  /** Defaults to the real helper client. */
  client?: AxHelperClient
  /** Whether the helper exists on this build. Defaults to the real check. */
  helperPresent?: () => boolean
  platform?: NodeJS.Platform
  /**
   * The one platform this adapter serves. Defaults to 'darwin'; the Windows backend (G24, dictation-insert-win.ts)
   * reuses this whole adapter (target binding, helper request, outcome classification, audit) over its own client.
   */
  expectedPlatform?: NodeJS.Platform
  /** The clock the guard measures target freshness with. */
  now?: () => number
  audit?: (detail: MacInsertAudit) => void
  /** Read at every insertion: may a paste stand in when the field refuses a direct write? Defaults to yes. */
  allowPaste?: () => boolean
  /**
   * Read at every insertion: the apps (bundle ids or process names) where the words are pasted instead of typed. Empty or
   * absent means none. The "never paste" choice (`allowPaste` false) wins over this list.
   */
  pasteApps?: () => readonly string[]
  /** Optional per-app delivery strategy LRU cache (V7). Defaults to a fresh instance per ports adapter. */
  deliveryMemory?: DeliveryStrategyMemory
  /** Optional in-app self-target adapter (MET-017) so dictating into Métis never needs Accessibility. */
  selfTarget?: SelfDictationTargetPorts | null
}

const fnv32 = (text: string): number => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/**
 * The terminal sink's transform, mirrored from the helper so a sanitized claim can be checked against the exact text
 * the helper must have written: control characters, DEL, C1, bidi overrides dropped; line breaks and tabs become a
 * space. Applied to every target (S-12: a newline must not reach a form field through the paste fallback); trailing
 * spaces are trimmed for terminals only. Keep in step with `terminalSafe` in native/mac-helper/main.swift.
 */
export function terminalSafeText(text: string, trimTrailing = true): string {
  let out = ''
  for (const char of text) {
    const v = char.codePointAt(0) as number
    if ([0x0a, 0x0d, 0x09, 0x0b, 0x0c, 0x85, 0x2028, 0x2029].includes(v)) out += ' '
    else if (
      v <= 0x1f ||
      (v >= 0x7f && v <= 0x9f) ||
      v === 0x200e ||
      v === 0x200f ||
      (v >= 0x202a && v <= 0x202e) ||
      (v >= 0x2066 && v <= 0x2069)
    )
      continue
    else out += char
  }
  return trimTrailing ? out.replace(/ +$/, '') : out
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** `<value sha256>.<length>.<selection start>.<selection length>`: the revision the helper compares again. */
const REVISION = /^([0-9a-f]{64})\.(\d{1,8})\.(\d{1,8})\.(\d{1,8})$/
const PROCESS_INSTANCE = /^p(\d{1,10})\.(\d{1,16})$/

/** The guard's target for one snapshot, or the reason none can be bound. Pure. */
export function targetFromSnapshot(snapshot: AxFocusSnapshot | null, observedAtMs: number): DictationTargetObservation {
  if (snapshot === null) return { kind: 'unavailable', reason: 'unsupported' }
  if (snapshot.status === 'permission') return { kind: 'unavailable', reason: 'permission' }
  if (snapshot.status === 'no_focus') return { kind: 'unavailable', reason: 'no_focus' }
  // A secure field is never bound, whatever else the snapshot says.
  if (snapshot.secure) {
    return {
      kind: 'unavailable',
      reason: 'secure_field',
      ...(snapshot.secureInputApp ? { secureInputApp: snapshot.secureInputApp } : {})
    }
  }
  const { pid, bundleId, processStartMs, windowId, token, valueHash, valueLength, selection } = snapshot
  if (
    pid === null ||
    bundleId === null ||
    processStartMs === null ||
    processStartMs <= 0 ||
    windowId === null ||
    token === null ||
    valueHash === null ||
    valueLength === null ||
    selection === null ||
    snapshot.valueTooLarge
  ) {
    return { kind: 'unavailable', reason: 'unsupported' }
  }
  const target: DictationTarget = {
    appId: bundleId,
    processInstanceId: `p${pid}.${processStartMs}`,
    windowId,
    elementId: token,
    focusRevision: fnv32(token),
    selectionRevision: fnv32(`${selection.location}:${selection.length}`),
    documentRevision: `${valueHash}.${valueLength}.${selection.location}.${selection.length}`,
    editable: snapshot.editable,
    secure: false,
    observedAtMs
  }
  const surrounding =
    typeof snapshot.beforeCaret === 'string' || typeof snapshot.afterCaret === 'string'
      ? { before: snapshot.beforeCaret ?? '', after: snapshot.afterCaret ?? '' }
      : undefined
  return {
    kind: 'target',
    target,
    ...(snapshot.caretRect ? { caretRect: snapshot.caretRect } : {}),
    ...(surrounding ? { surrounding } : {}),
    ...(snapshot.windowTitle ? { windowTitle: snapshot.windowTitle } : {})
  }
}

type HelperRequest = Parameters<AxHelperClient['insert']>[0]

/** The helper request that re-states exactly what the target bound, or null when the target is not one of ours. */
export function helperRequestFor(
  request: DictationInsertRequest,
  allowPaste = true,
  preferPaste = false
): HelperRequest | null {
  const { target, text } = request.args
  const revision = REVISION.exec(target.documentRevision)
  const instance = PROCESS_INSTANCE.exec(target.processInstanceId)
  if (!revision || !instance || target.secure || !target.editable || text.length === 0) return null
  const pid = Number(instance[1])
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2 ** 31 - 1) return null
  const processStartMs = Number(instance[2])
  if (!Number.isSafeInteger(processStartMs) || processStartMs <= 0) return null
  return {
    pid,
    processStartMs,
    windowId: target.windowId,
    token: target.elementId,
    valueHash: revision[1],
    valueLength: Number(revision[2]),
    selectionLocation: Number(revision[3]),
    selectionLength: Number(revision[4]),
    text,
    allowPaste,
    preferPaste: allowPaste && preferPaste
  }
}

function classify(result: AxInsertResult): MacInsertOutcome {
  if (result.outcome === 'verified')
    return { kind: 'inserted_verified', method: result.method === 'paste' ? 'paste' : 'ax' }
  if (result.outcome === 'unverified')
    return { kind: 'inserted_unverified', method: result.method === 'paste' ? 'paste' : 'ax' }
  const reason: AxRefusalReason | null = result.reason
  if (result.outcome === 'unsupported') return { kind: 'refused', reason: 'unsupported' }
  if (reason === 'secure_field' || reason === 'permission' || reason === 'unsupported')
    return { kind: 'refused', reason }
  return { kind: 'refused', reason: 'target_changed' }
}

export function createMacDictationPorts(deps: MacDictationPortsDeps = {}): DictationHostPorts {
  const client = deps.client ?? macAxHelperClient
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? Date.now
  const present = deps.helperPresent ?? (() => macHelperPresent(platform))
  const deliveryMemory = deps.deliveryMemory ?? createDeliveryStrategyMemory()
  // MET-017: When using the real macOS helper (not a mocked client), check if Métis's own
  // BrowserWindow is focused first so in-app dictation never requires macOS Accessibility.
  const selfTarget =
    deps.selfTarget !== undefined ? deps.selfTarget : deps.client === undefined ? createSelfDictationPorts() : null
  const usable = (): boolean => platform === (deps.expectedPlatform ?? 'darwin') && present()
  const audit = (detail: MacInsertAudit): void => {
    try {
      deps.audit?.(detail)
    } catch {
      /* an audit sink can never change what was written */
    }
  }
  const auditOnly = (
    outcome: MacInsertOutcome,
    request: DictationInsertRequest,
    result: AxInsertResult | null
  ): void => {
    audit({
      outcome: outcome.kind,
      ...(outcome.kind === 'refused' ? { reason: outcome.reason } : { method: outcome.method }),
      terminal: result?.terminal ?? false,
      sanitized: result?.sanitized ?? false,
      textLength: request.args.text.length,
      clipboard: result?.clipboard ?? 'not_used'
    })
  }

  const target: DictationTargetSource = {
    async captureTarget(): Promise<DictationTargetObservation> {
      if (selfTarget) {
        const selfObs = await selfTarget.captureTarget(now())
        if (selfObs !== null) return selfObs
      }
      if (!usable()) return { kind: 'unavailable', reason: 'unsupported' }
      let snapshot: AxFocusSnapshot | null
      try {
        snapshot = await client.snapshot()
      } catch {
        snapshot = null
      }
      // Stamped after the read returned: the guard measures freshness from the observation, not the request.
      return targetFromSnapshot(snapshot, now())
    }
  }

  const insertion: DictationInsertionPort = {
    async insert(request: DictationInsertRequest): Promise<DictationInsertionResult> {
      if (selfTarget && isSelfDictationTarget(request.args.target)) {
        const selfResult = await selfTarget.insert(request)
        if (selfResult !== null) return selfResult
      }
      if (!usable()) return { outcome: 'unsupported' }
      const allowPaste = deps.allowPaste?.() ?? true
      const targetKey = { appId: request.args.target.appId }
      let explicitPreferPaste = false
      try {
        explicitPreferPaste = allowPaste && pasteInsteadForApp(deps.pasteApps?.() ?? [], request.args.target.appId)
      } catch {
        /* an unreadable rule means type */
      }
      const memoryPreferPaste = allowPaste && !explicitPreferPaste && deliveryMemory.shouldPreferPaste(targetKey)
      const preferPaste = explicitPreferPaste || memoryPreferPaste
      const helperRequest = helperRequestFor(request, allowPaste, preferPaste)
      if (helperRequest === null) {
        auditOnly({ kind: 'refused', reason: 'target_changed' }, request, null)
        return { outcome: 'no_effect', evidenceId: 'ax:refused:target_changed' }
      }
      let result: AxInsertResult | null
      try {
        result = await client.insert(helperRequest)
      } catch {
        result = null
      }
      if (result === null) {
        if (memoryPreferPaste) deliveryMemory.recordOutcome(targetKey, 'paste_failed')
        // The helper died, timed out or answered nonsense after it may have written. Never retried, never verified.
        audit({
          outcome: 'inserted_unverified',
          terminal: false,
          sanitized: false,
          textLength: request.args.text.length,
          clipboard: 'not_used'
        })
        return { outcome: 'uncertain', evidenceId: 'ax:helper-failed' }
      }
      const outcome = classify(result)
      auditOnly(outcome, request, result)
      // A write may have reached the application even though the helper then refused or gave up: that is never a
      // "nothing happened" receipt (a retry would insert twice).
      if (result.attempted && (outcome.kind === 'refused' || result.outcome === 'unsupported')) {
        if (memoryPreferPaste) deliveryMemory.recordOutcome(targetKey, 'paste_failed')
        return { outcome: 'uncertain', evidenceId: 'ax:attempted' }
      }
      if (outcome.kind === 'refused') {
        if (memoryPreferPaste) deliveryMemory.recordOutcome(targetKey, 'paste_failed')
        return outcome.reason === 'unsupported'
          ? { outcome: 'unsupported' }
          : { outcome: 'no_effect', evidenceId: `ax:refused:${outcome.reason}` }
      }
      if (outcome.kind === 'inserted_unverified') {
        if (!result.terminal) {
          if (outcome.method === 'ax') deliveryMemory.recordOutcome(targetKey, 'ax_ignored')
          else if (outcome.method === 'paste') deliveryMemory.recordOutcome(targetKey, 'paste_failed')
        }
        return { outcome: 'uncertain', evidenceId: `ax:unverified:${outcome.method}` }
      }
      // A verified claim must name exactly the text this adapter expects the helper to have written: the dictated text,
      // or, when the helper reports making it inert, that text after the sink's own transform (trailing blanks trimmed for
      // a terminal only). Any other hash is not a verified insertion.
      const expected = sha256(
        result.sanitized ? terminalSafeText(request.args.text, result.terminal) : request.args.text
      )
      if (result.textHash !== expected) {
        return { outcome: 'uncertain', evidenceId: 'ax:text-hash-mismatch' }
      }
      // The receipt names the hash of the text actually inserted (`expected`, which the helper's hash was just checked
      // against). A terminal sink that rewrote the dictation did not insert the draft verbatim: that is never a verified
      // receipt for the original draft, so it settles uncertain and the session journals nothing.
      if (expected !== request.args.textHash) return { outcome: 'uncertain', evidenceId: 'ax:inert-not-verbatim' }
      if (!result.terminal) {
        if (outcome.method === 'ax') {
          deliveryMemory.recordOutcome(targetKey, 'ax_succeeded')
        } else if (outcome.method === 'paste') {
          deliveryMemory.recordOutcome(targetKey, memoryPreferPaste ? 'paste_succeeded' : 'ax_ignored')
        }
      }
      return {
        outcome: 'verified',
        receipt: {
          operationId: request.args.operationId,
          argsHash: request.argsHash,
          targetFingerprint: request.args.targetFingerprint,
          textHash: expected
        },
        evidenceId: `ax:verified:${outcome.method}${result.sanitized ? ':inert' : ''}`
      }
    }
  }
  return Object.freeze({ target, insertion })
}
