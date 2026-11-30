import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../../test-helpers/module-source'
import { TABS } from '../settings-tabs'

describe('Dust stays on the AI tab', () => {
  it('is searchable on AI, and Brain search no longer names Dust, Plane or ClickUp', () => {
    const brain = TABS.find((tab) => tab.id === 'intelligence')
    const ai = TABS.find((tab) => tab.id === 'ai')
    expect(brain?.keywords).not.toContain('dust')
    expect(brain?.keywords).toEqual(expect.arrayContaining(['connections', 'polo pre-sales', 'odoo', 'hubspot']))
    expect(brain?.keywords).not.toEqual(expect.arrayContaining(['plane', 'clickup']))
    expect(ai?.keywords).toContain('dust')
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
