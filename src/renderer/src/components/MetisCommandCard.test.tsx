import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

function button(node: ReactNode, label: string): ReactElement<{ 'aria-label'?: string; onClick?: () => void }> | null {
  if (!isValidElement(node)) return null
  if (node.type === 'button' && (node.props as { 'aria-label'?: string })['aria-label'] === label) {
    return node as ReactElement<{ 'aria-label'?: string; onClick?: () => void }>
  }
  for (const child of Children.toArray((node.props as { children?: ReactNode }).children)) {
    const found = button(child, label)
    if (found) return found
  }
  return null
}

describe('Métis action approval card', () => {
  it('shows the exact main-authored app target and confirms only on a click', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const onConfirm = vi.fn()
    const card = MetisCommandCard({
      state: { proposalId: 'a'.repeat(32), nonce: 'b'.repeat(64), expiresAt: Date.now() + 5_000, revision: 1,
        preview: { action: 'Open Notes', target: 'Apple Notes' } },
      micStatus: 'idle',
      onConfirm,
      onCancel: () => undefined,
      onStop: () => undefined
    })
    const markup = renderToStaticMarkup(card)

    expect(markup).toContain('Apple Notes')
    expect(markup).toContain('Confirm opening Apple Notes')
    expect(onConfirm).not.toHaveBeenCalled()
    button(card, 'Confirm opening Apple Notes')?.props.onClick?.()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('never offers Confirm for a proposal without a verified target preview', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const card = MetisCommandCard({
      state: { proposalId: 'a'.repeat(32), nonce: 'b'.repeat(64), expiresAt: Date.now() + 5_000, revision: 1 },
      micStatus: 'idle',
      onConfirm: () => undefined,
      onCancel: () => undefined,
      onStop: () => undefined
    })
    const markup = renderToStaticMarkup(card)

    expect(markup).not.toContain('Confirm opening')
    expect(markup).toContain('Cancel pending action')
  })

  it('does not offer Confirm for an expired preview', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const card = MetisCommandCard({
      state: { proposalId: 'a'.repeat(32), nonce: 'b'.repeat(64), expiresAt: Date.now() - 1, revision: 1,
        preview: { action: 'Open Notes', target: 'Apple Notes' } },
      micStatus: 'idle',
      onConfirm: () => undefined,
      onCancel: () => undefined,
      onStop: () => undefined
    })
    const markup = renderToStaticMarkup(card)

    expect(markup).not.toContain('Confirm opening Apple Notes')
    expect(markup).toContain('Cancel pending action')
  })

  it('distinguishes an explicit voice command from a meeting recording', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const card = MetisCommandCard({
      state: { proposalId: null },
      micStatus: 'listening',
      onConfirm: () => undefined,
      onCancel: () => undefined,
      onStop: () => undefined
    })
    const markup = renderToStaticMarkup(card)

    expect(markup).toContain('Listening for one command')
    expect(markup).toContain('Stop voice command')
    expect(markup).not.toContain('Start meeting')
  })

  it('lets the user explicitly start a new one-shot command after a finished turn', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const onStart = vi.fn()
    const card = MetisCommandCard({
      state: { proposalId: null }, micStatus: 'idle',
      onStart, onConfirm: () => undefined, onCancel: () => undefined, onStop: () => undefined
    })
    expect(renderToStaticMarkup(card)).toContain('Speak a voice command')
    button(card, 'Speak a voice command')?.props.onClick?.()
    expect(onStart).toHaveBeenCalledTimes(1)
  })

  it('lets the user stop a command while local transcription is still processing', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const onStop = vi.fn()
    const card = MetisCommandCard({
      state: { proposalId: null }, micStatus: 'finalizing',
      onConfirm: () => undefined, onCancel: () => undefined, onStop
    })
    expect(renderToStaticMarkup(card)).toContain('Stop voice command')
    button(card, 'Stop voice command')?.props.onClick?.()
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('does not offer Stop or another command after confirmation has started an OS action', async () => {
    const { MetisCommandCard } = await import('./MetisCommandCard')
    const card = MetisCommandCard({
      state: { proposalId: null }, micStatus: 'finalizing', executingTarget: 'Apple Notes',
      onStart: () => undefined, onConfirm: () => undefined, onCancel: () => undefined, onStop: () => undefined
    })
    const markup = renderToStaticMarkup(card)
    expect(markup).toContain('Opening Apple Notes')
    expect(markup).not.toContain('Stop voice command')
    expect(markup).not.toContain('Speak a voice command')
  })
})
