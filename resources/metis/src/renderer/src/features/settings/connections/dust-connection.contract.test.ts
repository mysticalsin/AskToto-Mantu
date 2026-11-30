import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../../test-helpers/module-source'
import { TABS } from '../settings-tabs'

describe('Dust lives under AI Models and Brain connections live under Connections', () => {
  it('makes Dust searchable on AI Models and connectors searchable on Connections without Plane or ClickUp', () => {
    const ai = TABS.find((tab) => tab.id === 'ai')
    const connections = TABS.find((tab) => tab.id === 'connections')
    expect(ai?.keywords).toContain('dust')
    expect(connections?.keywords).toEqual(
      expect.arrayContaining(['connections', 'polo pre-sales', 'odoo', 'hubspot'])
    )
    for (const tab of TABS) {
      expect(tab.keywords, tab.id).not.toEqual(expect.arrayContaining(['plane', 'clickup']))
    }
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
