import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IdentitySection } from './IdentitySection'

describe('MQA-304 — one working licence activation surface', () => {
  it('the member pass never exposes the unavailable legacy activation or import controls', () => {
    const html = renderToStaticMarkup(<IdentitySection managedTier="metis" />)
    expect(html).toContain('License Métis.')
    expect(html).not.toContain('Activation is not open yet')
    expect(html).not.toContain('license.metis')
    expect(html).not.toContain('<input')
  })

  it('Identity uses the verified Operator flow and its live status, not memberLicenseActivate', () => {
    const source = [
      readFileSync(join(__dirname, '../features/settings/SettingsRoot.tsx'), 'utf8'),
      readFileSync(join(__dirname, '../features/settings/OperatorLicenseCard.tsx'), 'utf8')
    ].join('\n')
    // Feature 003: the Identity block now renders in the About section, before AboutTab.
    const profile = source.slice(source.indexOf("{tab === 'about' && ("), source.indexOf("{tab === 'about' && <AboutTab"))
    // Feature 003: the licence field shows in About only once an Operator is set up. MVP scope (mvp-scope.ts): the
    // member pass shows only while SHOW_BEYOND_MVP is on.
    expect(profile).toMatch(
      /<OperatorLicenseCard\s+refreshSettings=\{refreshSettings\}\s+showIdentity=\{SHOW_BEYOND_MVP\}\s+showLicence=\{!!settings\.operatorUrl\.trim\(\)\}\s*\/>/
    )
    // G79: while the plan is still being checked the last confirmed tier is shown, never a blank Free.
    expect(source).toContain(
      '<IdentitySection managedTier={checking ? (plan?.lastKnownTier ?? null) : (status?.tier ?? null)} />'
    )
    expect(source).toContain('aria-label="Métis licence key"')
    const identity = readFileSync(join(__dirname, 'IdentitySection.tsx'), 'utf8')
    expect(identity).not.toMatch(/memberLicenseActivate|memberLicenseImportFile/)
  })
})
