import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../../test-helpers/module-source'
import { TABS } from '../settings-tabs'

describe('Dust and Brain connections live under AI & Connections', () => {
  it('is searchable on AI & Connections without naming retired Plane or ClickUp', () => {
    const ai = TABS.find((tab) => tab.id === 'ai')
    expect(ai?.keywords).toEqual(expect.arrayContaining(['dust', 'connections', 'polo pre-sales', 'odoo', 'hubspot']))
    expect(ai?.keywords).not.toEqual(expect.arrayContaining(['plane', 'clickup']))
  })

  it('does not mount the Dust row on Brain, and Settings still passes the key clearer', () => {
    const tab = readModuleSource(__dirname, '../IntelligenceTab').text
    const ai = readModuleSource(__dirname, '../AiSection').text
    const root = readModuleSource(__dirname, '../SettingsRoot').text
    expect(tab).not.toContain('<DustConnectionRow')
    expect(ai).toContain('<DustSetup')
    expect(root).toMatch(/<IntelligenceTab[\s\S]*clearKey=\{clearKey\}/)
    expect(ai).toContain('<DustSignInCard')
  })
})
