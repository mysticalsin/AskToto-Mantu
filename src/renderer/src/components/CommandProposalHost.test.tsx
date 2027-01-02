import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MetisCommandState } from '@shared/metis-command-contract'
import { commandLinePlace, CommandProposalHost } from './CommandProposalHost'

const proposal: MetisCommandState = {
  proposalId: 'a'.repeat(32),
  nonce: 'b'.repeat(64),
  argsHash: 'e'.repeat(64),
  expiresAt: 1_012_000,
  revision: 3,
  actionId: 'desktop.create_note',
  risk: 'create',
  appIconKey: 'notes',
  preview: { title: 'Create a note in Notes', argument: 'Groceries', confirmLabel: 'Create' }
}

describe('where the one-line notice sits', () => {
  it('has a row of its own under the full bar and lies on top elsewhere', () => {
    expect(commandLinePlace(true)).toBe('order-last')
    expect(commandLinePlace(false)).toContain('absolute')
  })

  // The circle's window is as small as the circle, so whatever lies on top of it takes its clicks.
  it('widens the window instead of covering the small circle', () => {
    expect(commandLinePlace(false, true)).not.toContain('absolute')
    expect(commandLinePlace(false, true)).toContain('w-[500px]')
  })

  it('gives the confirmation card a sized row of its own while minimized, and no other time', () => {
    const small = renderToStaticMarkup(<CommandProposalHost state={proposal} minimized />)
    expect(small).toMatch(/^<div data-hug-width="true" class="relative [^"]*h-\[360px\] w-\[500px\]"/)
    expect(renderToStaticMarkup(<CommandProposalHost state={proposal} />)).not.toContain('data-hug-width')
  })
})
