import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../../test-helpers/module-source'
import { TABS } from '../settings-tabs'

describe('Dust sits beside the other connections', () => {
  it('is searchable on Connections, with the MCP names, and still on AI', () => {
    const connections = TABS.find((tab) => tab.id === 'connections')
    const brain = TABS.find((tab) => tab.id === 'intelligence')
    const ai = TABS.find((tab) => tab.id === 'ai')
    expect(connections?.keywords).toContain('dust')
    expect(connections?.keywords).toEqual(
      expect.arrayContaining(['polo pre-sales', 'plane', 'clickup', 'microsoft 365'])
    )
    expect(brain?.keywords).not.toContain('dust')
    expect(brain?.keywords).not.toContain('polo pre-sales')
    expect(brain?.keywords).not.toContain('plane')
    expect(brain?.keywords).not.toContain('clickup')
    expect(ai?.keywords).toContain('dust')
  })

  it('mounts the Dust row on Connections, then the company brain slot', () => {
    const tab = readModuleSource(__dirname, './ConnectionsTab').text
    const brain = readModuleSource(__dirname, '../IntelligenceTab').text
    const root = readModuleSource(__dirname, '../SettingsRoot').text
    const slot = readModuleSource(__dirname, './CompanyBrainConnectionSlot').text
    expect(tab).toContain('<DustConnectionRow')
    expect(tab).toContain('clearKey={clearKey}')
    expect(tab).toContain('data-connection-id="dust"')
    const dustAt = tab.indexOf('<DustConnectionRow')
    const slotAt = tab.indexOf('<CompanyBrainConnectionSlot')
    const rowsAt = tab.indexOf('{rows.map')
    expect(slotAt).toBeGreaterThan(dustAt)
    expect(rowsAt).toBeGreaterThan(slotAt)
    expect(brain).toContain('<ConnectionsLinkRow')
    expect(brain).not.toContain('<DustConnectionRow')
    expect(brain).not.toContain('data-connection-row=')
    expect(brain).not.toContain('<CustomMcpSection')
    expect(brain).not.toContain('<M365ConnectSection')
    expect(root).toMatch(/<ConnectionsTab[\s\S]*?clearKey=\{clearKey\}/)
    const brainOpen = root.indexOf('<IntelligenceTab')
    const brainClose = root.indexOf('/>', brainOpen)
    expect(root.slice(brainOpen, brainClose)).not.toContain('clearKey')
    expect(slot).toContain('return null')
    expect(slot).not.toMatch(/window\.toto|fetch\(|https?:/)
  })

  it('does not branch on operating system and does not animate', () => {
    const row = readModuleSource(__dirname, './DustConnectionRow').text
    const view = readModuleSource(__dirname, './DustConnectionView').text
    expect(row).not.toMatch(/darwin|win32|MacIntel|process\.platform/)
    expect(view).not.toMatch(/darwin|win32|animate-|fade-up|transition/)
  })
})
