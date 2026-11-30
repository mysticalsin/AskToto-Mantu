import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_OPERATOR_URL } from '@shared/operator'
import { OPERATOR_URL_INVALID, OperatorUrlField, operatorUrlError } from './OperatorUrlField'

describe('OperatorUrlField (MF-107)', () => {
  // `effectiveUrl` is resolved in main (which sees METIS_OPERATOR_URL); the renderer has no process.env.
  const renderField = (value: string, effectiveUrl: string = DEFAULT_OPERATOR_URL): string =>
    renderToStaticMarkup(createElement(OperatorUrlField, { value, effectiveUrl, disabled: false, patch: vi.fn() }))

  it('clearly states the built-in default is in use and displays it outside placeholder when empty', () => {
    const html = renderField('')
    expect(html).toContain('Built-in default in use')
    const withoutPlaceholder = html.replace(/placeholder="[^"]*"/g, '')
    expect(withoutPlaceholder).toContain(`Active address: ${DEFAULT_OPERATOR_URL}`)
  })

  it('shows the address main resolved (a METIS_OPERATOR_URL override), not DEFAULT_OPERATOR_URL', () => {
    const override = 'https://env-operator.example.invalid'
    const html = renderField('', override).replace(/placeholder="[^"]*"/g, '')
    expect(html).toContain(`Active address: ${override}`)
    expect(html).not.toContain(`Active address: ${DEFAULT_OPERATOR_URL}`)
  })

  it('treats whitespace-only values as using the built-in default', () => {
    const html = renderField('   ')
    expect(html).toContain('Built-in default in use')
    expect(html).toContain(`Active address: ${DEFAULT_OPERATOR_URL}`)
  })

  it('hides the built-in default badge once a custom Operator URL is stored', () => {
    const custom = 'https://operator.example.invalid'
    const html = renderField(custom)
    expect(html).not.toContain('Built-in default in use')
    expect(html).toContain(`value="${custom}"`)
  })

  it('validates empty and https addresses while rejecting non-https values', () => {
    expect(operatorUrlError('')).toBeNull()
    expect(operatorUrlError('https://operator.example.invalid')).toBeNull()
    expect(operatorUrlError('http://operator.example.invalid')).toBe(OPERATOR_URL_INVALID)
  })
})
