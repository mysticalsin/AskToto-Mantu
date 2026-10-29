import { describe, expect, it } from 'vitest'
import type { ComputerElement, ComputerSnapshot } from '@shared/computer-control'
import {
  chooseElement,
  evaluatePostcondition,
  isDestructiveControl,
  validatePlanStep,
  type PlanStep
} from './action-selection'

const tok = (n: number): string => n.toString(16).padStart(32, '0')

function el(n: number, over: Partial<ComputerElement> = {}): ComputerElement {
  return {
    token: tok(n),
    parent: 0,
    role: 'AXButton',
    subrole: null,
    label: null,
    value: null,
    enabled: true,
    focused: false,
    secure: false,
    frame: [0, 0, 1, 1],
    actions: ['press', 'focus'],
    ...over
  }
}

const root = (over: Partial<ComputerElement> = {}): ComputerElement =>
  el(0, { parent: null, role: 'AXWindow', label: 'Compose', actions: [], ...over })

function snap(elements: ComputerElement[], over: Partial<ComputerSnapshot> = {}): ComputerSnapshot {
  return {
    pid: 1,
    bundleId: 'com.example.mail',
    windowId: 'w0123456789abcdef',
    revision: 1,
    truncated: false,
    secureInput: false,
    elements: [root(), ...elements],
    ...over
  }
}

const PROPOSAL = 'a'.repeat(32)
const step = (over: Partial<PlanStep>): PlanStep => ({
  action: 'press',
  target: { role: 'AXButton', labelEquals: 'Save draft' },
  proposalId: PROPOSAL,
  postcondition: { kind: 'present', target: { role: 'AXStaticText', labelEquals: 'Saved' } },
  ...over
})

describe('chooseElement: a pure, deterministic chooser over a snapshot and a typed target (G42)', () => {
  it('chooses the one element that matches, whatever the order of the tree', () => {
    const a = el(1, { label: 'Save draft' })
    const b = el(2, { label: 'Discard' })
    for (const tree of [
      [a, b],
      [b, a]
    ]) {
      const choice = chooseElement(snap(tree), step({}))
      expect(choice).toMatchObject({ kind: 'chosen' })
      expect(choice.kind === 'chosen' && choice.element.token).toBe(tok(1))
    }
  })

  it('matches labels case- and whitespace-insensitively, by equality, prefix, containment or an ancestor', () => {
    const tree = snap([
      el(1, { label: '  save   DRAFT ' }),
      el(2, { role: 'AXTextField', label: 'To', parent: 3 }),
      el(3, { role: 'AXGroup', label: 'Recipients', parent: 0, actions: [] })
    ])
    expect(chooseElement(tree, step({ target: { role: 'AXButton', labelEquals: 'Save Draft' } }))).toMatchObject({
      kind: 'chosen'
    })
    expect(chooseElement(tree, step({ target: { role: 'AXButton', labelContains: 'raft' } }))).toMatchObject({
      kind: 'chosen'
    })
    expect(
      chooseElement(tree, step({ action: 'focus', target: { role: 'AXTextField', within: 'recipients' } }))
    ).toMatchObject({ kind: 'chosen' })
  })

  it('stops with no_candidate for zero matches and ambiguous_target for more than one: it never guesses', () => {
    expect(chooseElement(snap([el(1, { label: 'Other' })]), step({}))).toEqual({ kind: 'none', reason: 'no_candidate' })
    expect(chooseElement(snap([el(1, { label: 'Save draft' }), el(2, { label: 'Save draft' })]), step({}))).toEqual({
      kind: 'none',
      reason: 'ambiguous_target'
    })
  })

  it('counts a forbidden duplicate: an exclusion may refuse but never steer the choice', () => {
    const tree = snap([el(1, { label: 'Save draft' }), el(2, { label: 'Save draft', secure: true })])
    expect(chooseElement(tree, step({}))).toEqual({ kind: 'none', reason: 'ambiguous_target' })
  })

  it('refuses a secure field, and set-value while secure keyboard input is on', () => {
    const field = el(1, { role: 'AXTextField', label: 'Password', secure: true, actions: ['focus', 'set-value'] })
    const plan = step({
      action: 'set-value',
      value: 'x',
      target: { role: 'AXTextField', labelEquals: 'Password' },
      postcondition: undefined
    })
    expect(chooseElement(snap([field]), plan)).toEqual({ kind: 'none', reason: 'forbidden_target' })
    const plain = el(2, { role: 'AXTextField', label: 'Note', actions: ['focus', 'set-value'] })
    const note = step({ ...plan, target: { role: 'AXTextField', labelEquals: 'Note' } })
    expect(chooseElement(snap([plain]), note)).toMatchObject({ kind: 'chosen' })
    expect(chooseElement(snap([plain], { secureInput: true }), note)).toEqual({
      kind: 'none',
      reason: 'forbidden_target'
    })
  })

  it('refuses a destructive control unless the owner agreed to it on the plan card (G97: never a plan flag)', () => {
    const tree = snap([el(1, { label: 'Delete account' })])
    const target = { role: 'AXButton', labelEquals: 'Delete account' }
    const base = step({ target })
    expect(chooseElement(tree, base)).toEqual({ kind: 'none', reason: 'forbidden_target' })
    // The old plan booleans are inert: a plan cannot grant itself destructive consent.
    const selfGranted = { ...base, allowDestructive: true, ownerConfirmedDestructive: true } as typeof base
    expect(chooseElement(tree, selfGranted)).toEqual({ kind: 'none', reason: 'forbidden_target' })
    expect(chooseElement(tree, selfGranted, { destructive: false })).toEqual({
      kind: 'none',
      reason: 'forbidden_target'
    })
    expect(chooseElement(tree, base, { destructive: true })).toMatchObject({ kind: 'chosen' })
  })

  it('reports a matching element that is off or does not support the step as not_actionable', () => {
    expect(chooseElement(snap([el(1, { label: 'Save draft', enabled: false })]), step({}))).toEqual({
      kind: 'none',
      reason: 'not_actionable'
    })
    expect(chooseElement(snap([el(1, { label: 'Save draft', actions: ['focus'] })]), step({}))).toEqual({
      kind: 'none',
      reason: 'not_actionable'
    })
  })

  it('treats a truncated snapshot as unable to prove a single match', () => {
    expect(chooseElement(snap([el(1, { label: 'Save draft' })], { truncated: true }), step({}))).toEqual({
      kind: 'none',
      reason: 'ambiguous_target'
    })
  })
})

describe('isDestructiveControl', () => {
  it.each([
    ['AXButton', 'Delete', null],
    ['AXButton', 'Remove from list', null],
    ['AXMenuItem', 'Empty Trash…', null],
    ['AXButton', 'Sign Out', null],
    ['AXButton', 'Send', null],
    ['AXButton', 'Place order', null],
    ['AXButton', 'Excluir', null],
    ['AXButton', 'Envoyer', null],
    ['AXButton', 'Allow', null],
    ['AXButton', 'Always Allow', null],
    ['AXButton', 'Install', null],
    ['AXButton', 'Grant access', null],
    ['AXButton', 'Open Anyway', null],
    ['AXButton', 'Trust', null],
    ['AXButton', 'Authorize', null],
    ['AXButton', null, 'AXCloseButton']
  ])('flags %s "%s" %s', (role, label, subrole) => {
    expect(isDestructiveControl(el(1, { role, label, subrole }))).toBe(true)
  })

  it.each([
    ['AXButton', 'Save draft'],
    ['AXButton', 'Sender settings'],
    ['AXTextField', 'Delete reason'],
    ['AXStaticText', 'Delete']
  ])('does not flag %s "%s"', (role, label) => {
    expect(isDestructiveControl(el(1, { role, label }))).toBe(false)
  })
})

describe('evaluatePostcondition: deterministic, from the next snapshot alone', () => {
  const field = (value: string | null, focused = false) =>
    el(1, { role: 'AXTextField', label: 'Subject', value, focused, actions: ['focus', 'set-value'] })
  const target = { role: 'AXTextField', labelEquals: 'Subject' }

  it('value_equals holds only for one matching element showing exactly that text', () => {
    const post = { kind: 'value_equals', target, text: 'Hello' } as const
    expect(evaluatePostcondition(snap([field('Hello')]), post)).toBe(true)
    expect(evaluatePostcondition(snap([field('Hello there')]), post)).toBe(false)
    expect(evaluatePostcondition(snap([field(null)]), post)).toBe(false)
    expect(evaluatePostcondition(snap([field('Hello'), field('Hello')]), post)).toBe(false)
    expect(evaluatePostcondition(snap([field('Hello')], { secureInput: true }), post)).toBe(false)
  })

  it('focused, present and absent', () => {
    expect(evaluatePostcondition(snap([field('x', true)]), { kind: 'focused', target })).toBe(true)
    expect(evaluatePostcondition(snap([field('x', false)]), { kind: 'focused', target })).toBe(false)
    expect(evaluatePostcondition(snap([field('x')]), { kind: 'present', target })).toBe(true)
    expect(evaluatePostcondition(snap([]), { kind: 'absent', target })).toBe(true)
    expect(evaluatePostcondition(snap([field('x')]), { kind: 'absent', target })).toBe(false)
    // Absence cannot be proven from a snapshot that was cut short.
    expect(evaluatePostcondition(snap([], { truncated: true }), { kind: 'absent', target })).toBe(false)
  })
})

describe('validatePlanStep', () => {
  it('derives a postcondition for set-value and focus, and demands one for press and select', () => {
    const t = { role: 'AXTextField', labelEquals: 'Subject' }
    expect(validatePlanStep({ action: 'set-value', value: 'Hi', target: t, proposalId: PROPOSAL })).toMatchObject({
      ok: true,
      postcondition: { kind: 'value_equals', text: 'Hi' }
    })
    expect(validatePlanStep({ action: 'focus', target: t, proposalId: PROPOSAL })).toMatchObject({
      ok: true,
      postcondition: { kind: 'focused' }
    })
    expect(validatePlanStep({ action: 'press', target: t, proposalId: PROPOSAL })).toEqual({ ok: false })
    expect(validatePlanStep({ action: 'select', target: t, proposalId: PROPOSAL })).toEqual({ ok: false })
  })

  it('rejects a malformed step, and a value that no snapshot could show back', () => {
    const t = { role: 'AXTextField', labelEquals: 'Subject' }
    expect(validatePlanStep({ action: 'set-value', target: t, proposalId: PROPOSAL })).toEqual({ ok: false })
    expect(validatePlanStep({ action: 'press', value: 'x', target: t, proposalId: PROPOSAL })).toEqual({ ok: false })
    expect(validatePlanStep({ action: 'focus', target: t, proposalId: 'nope' })).toEqual({ ok: false })
    expect(validatePlanStep({ action: 'focus', target: { role: '' }, proposalId: PROPOSAL })).toEqual({ ok: false })
    expect(validatePlanStep({ action: 'set-value', value: 'x'.repeat(500), target: t, proposalId: PROPOSAL })).toEqual({
      ok: false
    })
    expect(
      validatePlanStep({
        action: 'set-value',
        value: 'x'.repeat(500),
        target: t,
        proposalId: PROPOSAL,
        postcondition: { kind: 'present', target: { role: 'AXStaticText', labelEquals: 'Done' } }
      })
    ).toMatchObject({ ok: true })
  })
})
