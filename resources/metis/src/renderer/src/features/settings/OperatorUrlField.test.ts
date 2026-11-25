import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_OPERATOR_URL } from '@shared/operator'
import { OperatorUrlField } from './OperatorUrlField'

// The shipped Operator stays the default. The not-configured copy appears only when the address was cleared to empty.
describe('Operator address field and the not-configured state', () => {
  const field = (value: string, notConfigured?: boolean): string =>
    renderToStaticMarkup(
      createElement(OperatorUrlField, {
        value,
        disabled: false,
        notConfigured,
        patch: (_p: Partial<PublicSettings>) => undefined
      })
    )

  it('shows the not-configured copy when the address is cleared', () => {
    const html = field('', true)
    expect(html).toContain('Not configured: no Operator is connected, so nothing is reported.')
    expect(html).toContain('Cleared by IT: no Operator is used.')
    expect(html).not.toContain('Leave empty to use')
    expect(html).toContain('Changing this address disconnects your licence')
  })

  it('does not claim it is unconfigured for the default (unset) address', () => {
    const html = field('')
    expect(html).not.toContain('Not configured')
    expect(html).toContain(DEFAULT_OPERATOR_URL)
    expect(html).toContain('Leave empty to use')
    expect(html).not.toContain('Cleared by IT')
  })
})
