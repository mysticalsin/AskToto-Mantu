/**
 * action-selection.ts: the pure half of the bounded action-selection loop (G42, CAP-24).
 *
 * No model call, no clock, no I/O. `chooseElement` is a function of a snapshot and a typed plan step: the same inputs
 * always choose the same element, whatever order the tree came in. Three rules shape it:
 *  - Unique or nothing. Every element matching the typed target counts, forbidden ones included, so zero matches and two
 *    matches both stop with a typed reason. An exclusion may refuse an element; it never steers the choice to another.
 *  - Forbidden is decided before anything is sent: secure fields, set-value while secure keyboard input is on, and
 *    destructive controls unless the owner agreed to them on the plan's confirm card (G97: the consent comes from the
 *    consumed plan approval, never from a flag in the plan).
 *  - Success is a postcondition read from the next snapshot, not a feeling. The port's own readback must also verify.
 *
 * Application text (labels, values) is data used only to compare; it is never returned, logged or stored.
 */
import {
  COMPUTER_ACTIONS,
  COMPUTER_LIMITS,
  type ComputerAction,
  type ComputerElement,
  type ComputerSnapshot
} from '@shared/computer-control'
import { cleanApplicationText } from './computer-control'

/** A typed description of one element. Labels compare case- and whitespace-insensitively. */
export interface TargetDescription {
  /** Exact Accessibility role, for example `AXTextField`. */
  role: string
  subrole?: string
  labelEquals?: string
  labelContains?: string
  /** The label of some ancestor (equality). */
  within?: string
  focused?: boolean
}

export type Postcondition =
  | { kind: 'value_equals'; target: TargetDescription; text: string }
  | { kind: 'focused'; target: TargetDescription }
  | { kind: 'present'; target: TargetDescription }
  | { kind: 'absent'; target: TargetDescription }

export interface PlanStep {
  action: ComputerAction
  target: TargetDescription
  /** Required for, and only for, set-value. */
  value?: string
  /** The confirmed proposal this step's envelope derives from. */
  proposalId: string
  /** Derived for set-value (value_equals) and focus (focused); required for press and select. */
  postcondition?: Postcondition
}

/** What the owner agreed to on the plan's confirm card (plan-approvals.ts). Absent means nothing destructive. */
export interface SelectionConsent {
  destructive: boolean
}

export type SelectionRefusal = 'no_candidate' | 'ambiguous_target' | 'forbidden_target' | 'not_actionable'
export type Selection = { kind: 'chosen'; element: ComputerElement } | { kind: 'none'; reason: SelectionRefusal }

const norm = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

function ancestorsOf(snapshot: ComputerSnapshot, element: ComputerElement): ComputerElement[] {
  const out: ComputerElement[] = []
  let at = element.parent
  for (let depth = 0; at !== null && depth < COMPUTER_LIMITS.maxDepth; depth += 1) {
    const node: ComputerElement | undefined = snapshot.elements[at]
    if (!node) break
    out.push(node)
    at = node.parent
  }
  return out
}

function matches(snapshot: ComputerSnapshot, element: ComputerElement, target: TargetDescription): boolean {
  if (element.role !== target.role) return false
  if (target.subrole !== undefined && element.subrole !== target.subrole) return false
  const label = element.label === null ? null : norm(element.label)
  if (target.labelEquals !== undefined && label !== norm(target.labelEquals)) return false
  if (target.labelContains !== undefined && (label === null || !label.includes(norm(target.labelContains))))
    return false
  if (target.focused !== undefined && element.focused !== target.focused) return false
  if (target.within !== undefined) {
    const wanted = norm(target.within)
    if (!ancestorsOf(snapshot, element).some((node) => node.label !== null && norm(node.label) === wanted)) return false
  }
  return true
}

const PRESSABLE_ROLES: ReadonlySet<string> = new Set([
  'AXButton',
  'AXMenuItem',
  'AXMenuBarItem',
  'AXMenuButton',
  'AXPopUpButton',
  'AXLink'
])

/**
 * PROPOSED: whole words and phrases that make a pressable control destructive or irreversible: deletion, sign-out,
 * sending and publishing, spending money. English, French, Portuguese and Spanish. A label list is best effort; the
 * real guards are the confirmation card and a target that names exactly one control.
 */
const DESTRUCTIVE_WORDS = [
  'delete',
  'remove',
  'erase',
  'discard',
  'trash',
  'clear',
  'reset',
  'format',
  'uninstall',
  'quit',
  'sign out',
  'log out',
  'logout',
  'empty',
  'purge',
  'wipe',
  'destroy',
  'send',
  'submit',
  'publish',
  'post',
  'buy',
  'purchase',
  'pay',
  'place order',
  'subscribe',
  'donate',
  'transfer',
  'withdraw',
  'allow',
  'install',
  'grant',
  'open anyway',
  'trust',
  'authorize',
  'authorise',
  'supprimer',
  'effacer',
  'envoyer',
  'excluir',
  'apagar',
  'remover',
  'enviar',
  'eliminar',
  'borrar'
]
const DESTRUCTIVE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${DESTRUCTIVE_WORDS.map((w) => w.replace(' ', '\\s+')).join('|')})(?![\\p{L}\\p{N}])`,
  'u'
)

export function isDestructiveControl(element: ComputerElement): boolean {
  if (element.subrole === 'AXCloseButton') return true
  if (!PRESSABLE_ROLES.has(element.role) || element.label === null) return false
  return DESTRUCTIVE_PATTERN.test(norm(element.label))
}

export function chooseElement(snapshot: ComputerSnapshot, step: PlanStep, consent?: SelectionConsent): Selection {
  // A snapshot cut at a limit cannot prove that nothing else matches.
  const found = snapshot.elements.filter((element) => matches(snapshot, element, step.target))
  if (found.length === 0) return { kind: 'none', reason: 'no_candidate' }
  if (found.length > 1 || snapshot.truncated) return { kind: 'none', reason: 'ambiguous_target' }
  const element = found[0] as ComputerElement
  if (element.secure || (step.action === 'set-value' && snapshot.secureInput)) {
    return { kind: 'none', reason: 'forbidden_target' }
  }
  if (isDestructiveControl(element) && consent?.destructive !== true) {
    return { kind: 'none', reason: 'forbidden_target' }
  }
  if (!element.enabled || !element.actions.includes(step.action)) return { kind: 'none', reason: 'not_actionable' }
  return { kind: 'chosen', element }
}

/** True only when the snapshot proves it. A truncated snapshot proves presence but never absence. */
export function evaluatePostcondition(snapshot: ComputerSnapshot, postcondition: Postcondition): boolean {
  const found = snapshot.elements.filter((element) => matches(snapshot, element, postcondition.target))
  switch (postcondition.kind) {
    case 'present':
      return found.length >= 1
    case 'absent':
      return found.length === 0 && !snapshot.truncated
    case 'focused':
      return found.length === 1 && !snapshot.truncated && (found[0] as ComputerElement).focused
    case 'value_equals': {
      if (found.length !== 1 || snapshot.truncated || snapshot.secureInput) return false
      const element = found[0] as ComputerElement
      if (element.secure || element.value === null) return false
      return element.value === cleanApplicationText(postcondition.text, COMPUTER_LIMITS.maxValueChars)
    }
  }
}

const PROPOSAL_ID = /^[0-9a-f]{32}$/
const validTarget = (target: TargetDescription | undefined): boolean =>
  !!target && typeof target.role === 'string' && target.role.length > 0 && target.role.length <= 80

/** Whether a snapshot could show `text` back exactly: short enough and free of what cleaning would change. */
const showsBackExactly = (text: string): boolean =>
  text.length <= COMPUTER_LIMITS.maxValueChars && cleanApplicationText(text, COMPUTER_LIMITS.maxValueChars) === text

/** A step as the loop will run it, with its postcondition settled, or `ok: false` for a step that must not run. */
export function validatePlanStep(step: PlanStep): { ok: false } | ({ ok: true } & { postcondition: Postcondition }) {
  if (!(COMPUTER_ACTIONS as readonly string[]).includes(step.action)) return { ok: false }
  if (!PROPOSAL_ID.test(step.proposalId) || !validTarget(step.target)) return { ok: false }
  if (step.action === 'set-value') {
    if (typeof step.value !== 'string' || step.value.length > COMPUTER_LIMITS.maxSetValueChars) return { ok: false }
  } else if (step.value !== undefined) {
    return { ok: false }
  }
  if (step.postcondition) {
    if (!validTarget(step.postcondition.target)) return { ok: false }
    return { ok: true, postcondition: step.postcondition }
  }
  if (step.action === 'set-value' && typeof step.value === 'string' && showsBackExactly(step.value)) {
    return { ok: true, postcondition: { kind: 'value_equals', target: step.target, text: step.value } }
  }
  if (step.action === 'focus') {
    return { ok: true, postcondition: { kind: 'focused', target: step.target } }
  }
  // A press or a select has no deterministic default, and a value no snapshot could show back has none either.
  return { ok: false }
}
