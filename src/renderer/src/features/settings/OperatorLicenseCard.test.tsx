import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OperatorLicenseCard } from './OperatorLicenseCard'

const refresh = async (): Promise<void> => undefined

describe('Settings focus: the licence is a status, not a choice (DESIGN.md D-2, SETFOCUS AC-8)', () => {
  it('Account shows the seat status and asks before showing a key field', () => {
    const html = renderToStaticMarkup(<OperatorLicenseCard refreshSettings={refresh} keyEntry="on-request" />)
    expect(html).toContain('Métis seat')
    expect(html).toContain('I have a licence key')
    expect(html).not.toContain('aria-label="Métis licence key"')
    expect(html).not.toContain('Activate the licence your administrator provided.')
  })

  it('administrators keep the key field', () => {
    const html = renderToStaticMarkup(<OperatorLicenseCard refreshSettings={refresh} />)
    expect(html).toContain('aria-label="Métis licence key"')
    expect(html).not.toContain('I have a licence key')
  })
})
