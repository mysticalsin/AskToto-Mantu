/**
 * Computer control contracts (G38, CAP-24, D-20 option B): the types the Métis-owned Accessibility helper port speaks.
 *
 * Renderer-safe by construction: plain data, no Node or Electron import, nothing that is an Accessibility reference.
 * An element is only ever named by an opaque per-snapshot token. Text that came out of another application (a label,
 * a value) is untrusted data: it can describe an element, it can never grant authority (R124), and it never reaches a
 * log, an audit line or a receipt.
 */
import type { DesktopActionReceipt } from './desktop-actions'

export const COMPUTER_CONTROL_PROTOCOL_VERSION = 1

/** One action per call. Every one of them is a confirmed effect: only a snapshot is read-only. */
export const COMPUTER_ACTIONS = ['press', 'focus', 'set-value', 'select'] as const
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number]

export const COMPUTER_LIMITS = {
  /** Nodes in one snapshot. The tree is cut here and the snapshot says so. */
  maxNodes: 300,
  maxDepth: 12,
  /** UTF-16 units kept of a label and of a readable value. */
  maxLabelChars: 120,
  maxValueChars: 200,
  /** UTF-16 units of text a set-value may carry. */
  maxSetValueChars: 4_000,
  /** Helper wall-clock budget for walking one tree. */
  snapshotBudgetMs: 2_500
} as const

/** `[x, y, width, height]` in global screen points with a top-left origin (Accessibility space, not AppKit). */
export type ComputerFrame = readonly [number, number, number, number]

export interface ComputerElement {
  /** Opaque, valid for exactly this snapshot of this window of this process. */
  token: string
  /** Index of the parent in `elements`, or null for the window's own root. */
  parent: number | null
  role: string
  subrole: string | null
  /** Untrusted text from the application, clipped and stripped of control characters. */
  label: string | null
  /** Untrusted text. Always null for a secure field and while secure keyboard input is on. */
  value: string | null
  enabled: boolean
  focused: boolean
  secure: boolean
  frame: ComputerFrame
  /** What the helper would accept for this element right now. */
  actions: readonly ComputerAction[]
}

export interface ComputerSnapshot {
  pid: number
  bundleId: string
  windowId: string
  /** Monotonic per helper process. Any newer snapshot makes this one stale. */
  revision: number
  /** The tree was cut at a limit or the time budget. */
  truncated: boolean
  /** Secure keyboard input is on somewhere: every value is withheld and set-value is refused. */
  secureInput: boolean
  elements: readonly ComputerElement[]
}

/** The window the owner granted: the app that is in front. The pid is re-checked against the system by the helper. */
export interface ComputerWindowGrant {
  bundleId: string
  pid: number
}

export const COMPUTER_REFUSAL_REASONS = [
  /** The request is not the documented shape. */
  'invalid_request',
  'unsupported_platform',
  'helper_unavailable',
  /** Accessibility is not granted to Métis. */
  'permission',
  'meeting_active',
  /** The app is on the never-drive list (Métis itself, credential and security prompts). */
  'denied_app',
  'not_granted',
  'not_frontmost',
  'no_window',
  /** A secure field, or secure keyboard input is on. Never read, never written. */
  'secure_field',
  /** The token, snapshot revision, window or process is no longer the one the token was issued for. */
  'stale_token',
  'target_changed',
  'window_changed',
  'not_enabled',
  'unsupported_action',
  'value_too_large',
  /** The idempotency key was already dispatched: replays wait for reconciliation (G39). */
  'replay_blocked',
  /** The approval does not bind this exact act. */
  'not_confirmed',
  'cancelled',
  'released',
  /** The durable receipt of the act could not be written first, so nothing was sent (G39). */
  'receipt_unavailable'
] as const
export type ComputerRefusalReason = (typeof COMPUTER_REFUSAL_REASONS)[number]

export type ComputerSnapshotResult =
  | { status: 'ok'; snapshot: ComputerSnapshot }
  | { status: 'refused'; reason: ComputerRefusalReason }

/** What the helper read back after the act. Hashes and lengths only: no label and no value text. */
export interface ComputerReadback {
  exists: boolean
  enabled: boolean
  focused: boolean
  selected: boolean | null
  valueHash: string | null
  valueLength: number | null
  /** Something observable about the element or its window differs from before the act. */
  stateChanged: boolean
}

export type ComputerEvidence = 'value_match' | 'focus_match' | 'selected_match' | 'state_changed' | 'none'

/**
 * verified: the readback shows the intended state (or, for a press, an observed change).
 * unverified: the act was sent and the readback shows nothing: the effect may or may not have happened.
 * failed: Accessibility reported the act as refused. uncertain: the helper vanished or timed out mid-act.
 * refused: nothing was sent.
 */
export type ComputerActOutcome = 'verified' | 'unverified' | 'failed' | 'uncertain' | 'refused'

export interface ComputerActResult {
  outcome: ComputerActOutcome
  reason: ComputerRefusalReason | null
  /** An act may have reached the application, whatever the outcome says. */
  attempted: boolean
  evidence: ComputerEvidence
  readback: ComputerReadback | null
  /** Only for `verified`, bound to the envelope the caller supplied (observed-receipt rule). */
  receipt: DesktopActionReceipt | null
}

export type ComputerControlStatus =
  | { available: false; reason: 'unsupported_platform' | 'helper_unavailable' }
  | { available: true; accessibility: 'granted' | 'denied'; secureInput: boolean }

/** Refusal copy a card can show. Fixed text; never application text. */
export const COMPUTER_REFUSAL_COPY: Readonly<Record<ComputerRefusalReason, string>> = {
  invalid_request: 'That request was not understood, so nothing was done.',
  unsupported_platform: 'Computer control is not available on this system yet.',
  helper_unavailable: 'The computer control helper is not running, so nothing was done.',
  permission: 'Allow Métis in System Settings, Privacy and Security, Accessibility.',
  meeting_active: 'Computer control is paused while a meeting is recording.',
  denied_app: 'Métis does not control that app.',
  not_granted: 'That window was not the one you chose.',
  not_frontmost: 'The app you chose is not in front.',
  no_window: 'That app has no open window to look at.',
  secure_field: 'That is a secure field. Métis does not read or change it.',
  stale_token: 'The screen changed. Looking again before doing anything.',
  target_changed: 'The app changed. Looking again before doing anything.',
  window_changed: 'The window changed. Looking again before doing anything.',
  not_enabled: 'That control is turned off.',
  unsupported_action: 'That control does not support this step.',
  value_too_large: 'That text is too long to enter.',
  replay_blocked: 'That step already ran. Checking whether it completed.',
  not_confirmed: 'That step was not the one you confirmed.',
  cancelled: 'Stopped before anything was done.',
  released: 'Control was given back before anything was done.',
  receipt_unavailable: 'Métis could not keep a record of that step, so it did not do it.'
}
