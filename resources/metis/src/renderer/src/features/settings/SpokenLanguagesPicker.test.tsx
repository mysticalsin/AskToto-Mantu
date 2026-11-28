import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SpokenLanguagesPicker, toggleSpokenLanguage } from './SpokenLanguagesPicker'

type NodeProps = {
  children?: ReactNode
  onClick?: () => void
  disabled?: boolean
  'aria-label'?: string
  'aria-checked'?: boolean
  role?: string
}

function walk(node: ReactNode, visit: (el: ReactElement<NodeProps>) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isValidElement<NodeProps>(node)) return
  visit(node)
  walk(node.props.children, visit)
}

function button(tree: ReactNode, label: string): ReactElement<NodeProps> {
  let found: ReactElement<NodeProps> | undefined
  walk(tree, (el) => {
    if (el.props['aria-label'] === label) found = el
  })
  if (!found) throw new Error(`missing ${label}`)
  return found
}

const settings = (spoken: string[], managedKeys: string[]) => ({ asrSpokenLanguages: spoken, managedKeys })

describe('SpokenLanguagesPicker', () => {
  it('toggles a language through patch({ asrSpokenLanguages })', () => {
    expect(toggleSpokenLanguage(['English'], 'French')).toEqual(['English', 'French'])
    expect(toggleSpokenLanguage(['English', 'French'], 'English')).toEqual(['French'])
    const patch = vi.fn()
    const tree = SpokenLanguagesPicker({ settings: settings(['English'], []), patch })
    button(tree, 'French').props.onClick?.()
    expect(patch).toHaveBeenCalledWith({ asrSpokenLanguages: ['English', 'French'] })
    button(tree, 'English').props.onClick?.()
    expect(patch).toHaveBeenCalledWith({ asrSpokenLanguages: [] })
  })

  it('disables every control and shows ManagedChip when the key is managed', () => {
    const patch = vi.fn()
    const tree = SpokenLanguagesPicker({
      settings: settings(['English'], ['asrSpokenLanguages']),
      patch
    })
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('Managed by your organization')
    const labels: string[] = []
    walk(tree, (el) => {
      if (el.props.role === 'checkbox') {
        labels.push(el.props['aria-label'] ?? '')
        expect(el.props.disabled).toBe(true)
      }
    })
    expect(labels).toContain('English')
    expect(labels).toContain('French')
    button(tree, 'French').props.onClick?.()
    expect(patch).not.toHaveBeenCalled()
  })

  it('stops at 12 languages', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `L${i}x`)
    expect(toggleSpokenLanguage(twelve, 'French')).toEqual(twelve)
    const patch = vi.fn()
    const tree = SpokenLanguagesPicker({ settings: settings(twelve, []), patch })
    expect(button(tree, 'French').props.disabled).toBe(true)
    button(tree, 'French').props.onClick?.()
    expect(patch).not.toHaveBeenCalled()
  })
})
