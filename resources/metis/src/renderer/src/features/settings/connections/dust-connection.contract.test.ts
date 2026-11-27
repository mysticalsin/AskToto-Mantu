import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../../test-helpers/module-source'
import { TABS } from '../settings-tabs'

describe('Dust sits beside the other connections', () => {
  it('is searchable on the same settings tab as the MCP cards', () => {
    const brain = TABS.find((tab) => tab.id === 'intelligence')
    const ai = TABS.find((tab) => tab.id === 'ai')
    expect(brain?.keywords).toContain('dust')
    expect(brain?.keywords).toEqual(
      expect.arrayContaining(['connections', 'polo pre-sales', 'crm', 'plane', 'clickup'])
    )
    expect(ai?.keywords).toContain('dust')
  })

  it('mounts the Dust row on that tab and passes the key clearer', () => {
    const tab = readModuleSource(__dirname, '../IntelligenceTab').text
    const root = readModuleSource(__dirname, '../SettingsRoot').text
    expect(tab).toContain('<DustConnectionRow')
    expect(tab).toContain('clearKey={clearKey}')
    const connectionsAt = tab.indexOf('title="Connections"')
    const dustAt = tab.indexOf('<DustConnectionRow')
    const bidstackAt = tab.indexOf('data-connection-row="bidstack"')
    expect(dustAt).toBeGreaterThan(connectionsAt)
    expect(bidstackAt).toBeGreaterThan(dustAt)
    expect(tab).toContain('title="Connections"')
    expect(tab).toContain('data-connection-row="bidstack"')
    expect(tab).toContain('data-connection-row="plane"')
    expect(tab).toContain('data-connection-row="clickup"')
    expect(tab).not.toContain('title="Polo Pre-Sales"')
    expect(root).toMatch(/<IntelligenceTab[\s\S]*clearKey=\{clearKey\}/)
  })

  it('does not branch on operating system and does not animate', () => {
    const row = readModuleSource(__dirname, './DustConnectionRow').text
    const view = readModuleSource(__dirname, './DustConnectionView').text
    expect(row).not.toMatch(/darwin|win32|MacIntel|process\.platform/)
    expect(view).not.toMatch(/darwin|win32|animate-|fade-up|transition/)
  })
})
