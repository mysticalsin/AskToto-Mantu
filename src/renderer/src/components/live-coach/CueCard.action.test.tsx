import { describe, expect, it, vi } from 'vitest'
import type { CoachCue } from '@shared/live-coach/types'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { CueCard } from './CueCard'

const cue: CoachCue = {
  id: 'source:action:clickup:9000',
  type: 'action',
  key: 'source:action:clickup:9000',
  chip: 'Suggested action',
  say: 'Add this to ClickUp?',
  why: 'You promised it on this call. Nothing is added until you confirm.',
  action: {
    connectionId: 'bidstack',
    connectionLabel: 'ClickUp',
    toolName: 'clickup_create_task',
    args: { title: 'Send the pack', description: 'From a call: "Send the pack"' },
    preview: 'Add to ClickUp: "Send the pack"'
  },
  createdAtMs: 0,
  evidenceT: 9000,
  priority: 22
}

function setup() {
  const onDone = vi.fn()
  const onNotUseful = vi.fn()
  const onAction = vi.fn()
  const root = CueCard({ cue, onDone, onNotUseful, onAction }) as unknown as El
  const buttons = elementsOf(root).filter((e) => e.type === 'button')
  return { root, buttons, onDone, onNotUseful, onAction }
}

function labelOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(labelOf).join('')
  if (typeof node === 'object' && node !== null && 'props' in node) {
    const props = (node as El).props
    if (props['aria-hidden'] === true || props['aria-hidden'] === 'true') return ''
    return labelOf(props.children)
  }
  return ''
}

describe('CueCard with a suggested action', () => {
  it('shows exactly what will be added and where, with context tone', () => {
    const { root } = setup()
    expect(textOf(root)).toContain('Add to ClickUp: "Send the pack"')
    expect(root.props['data-cue-tone']).toBe('context')
  })
  it('has a confirm button named for the connection, and Skip, and no Used it', () => {
    const names = setup().buttons.map((b) => labelOf(b).trim())
    expect(names).toContain('Add to ClickUp')
    expect(names).toContain('Skip')
    expect(names).not.toContain('Used it')
  })
  it('sends only when the person clicks the confirm button', () => {
    const { buttons, onAction } = setup()
    expect(onAction).not.toHaveBeenCalled()
    buttons.find((b) => labelOf(b).trim() === 'Add to ClickUp')?.props.onClick()
    expect(onAction).toHaveBeenCalledTimes(1)
  })
  it('never sends on Enter or any key: Enter on the card is not a confirm', () => {
    const { root, onAction, onDone } = setup()
    root.props.onKeyDown({
      key: 'Enter',
      target: root,
      currentTarget: root,
      preventDefault: () => {},
      stopPropagation: () => {}
    })
    expect(onAction).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })
  it('keeps Escape as Skip', () => {
    const { root, onNotUseful } = setup()
    root.props.onKeyDown({
      key: 'Escape',
      target: root,
      currentTarget: root,
      preventDefault: () => {},
      stopPropagation: () => {}
    })
    expect(onNotUseful).toHaveBeenCalledTimes(1)
  })
  it('has no confirm button when no handler is given', () => {
    const root = CueCard({ cue, onDone: () => {}, onNotUseful: () => {} }) as unknown as El
    const names = elementsOf(root)
      .filter((e) => e.type === 'button')
      .map((b) => labelOf(b).trim())
    expect(names).not.toContain('Add to ClickUp')
  })
})
