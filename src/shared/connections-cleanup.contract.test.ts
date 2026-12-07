/**
 * One Settings place for data connections: Brain. Plane and ClickUp are not live connectors.
 * Odoo, HubSpot, Spotlight Ref and a manual custom MCP card replace them.
 * Model sign-in (API key, CLI, Dust) stays on the AI tab.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './ipc'
import { McpConnectionKindSchema } from './mcp-connections'
import { planSettingsMigration, SETTINGS_VERSION_KEY } from './settings-migrations'

const ROOT = join(__dirname, '../..')
const TS = String.fromCharCode(46) + 'ts'
const TSX = String.fromCharCode(46) + 'tsx'

function source(path: string, tsx = false): string {
  return readFileSync(join(ROOT, path + (tsx ? TSX : TS)), 'utf8')
}

function keywordBlock(tabs: string, id: string, nextId: string): string[] {
  const start = tabs.indexOf(`id: '${id}'`)
  const end = tabs.indexOf(`id: '${nextId}'`)
  const block = tabs.slice(start, end)
  const list = block.slice(block.indexOf('keywords:'))
  return [...list.matchAll(/'([^']*)'/g)].map((match) => match[1])
}

describe('one Connections section', () => {
  const tab = source('src/renderer/src/features/settings/IntelligenceTab', true)
  const connections = source('src/renderer/src/features/settings/BrainConnectionsSection', true)
  const ai = source('src/renderer/src/features/settings/AiSection', true)

  it('keeps a single Brain Connections section and no second copy', () => {
    expect(tab.match(/<BrainConnectionsSection/g)).toHaveLength(1)
    expect(tab).not.toContain('title="Connections"')
    expect(connections.match(/title="Connections"/g)).toHaveLength(1)
    expect(connections).toContain('data-connection-row="bidstack"')
    expect(connections).toContain('data-connection-row="odoo"')
    expect(connections).toContain('data-connection-row="hubspot"')
    expect(connections).toContain('data-connection-row="spotlight-ref"')
    expect(connections).toContain('data-connection-row="custom"')
    expect(connections).not.toContain('data-connection-row="plane"')
    expect(connections).not.toContain('data-connection-row="clickup"')
    expect(tab).not.toContain('<PlaneCard')
    expect(tab).not.toContain('<ClickupCard')
    expect(ai).toContain('<AiConnectCard')
    expect(ai).toContain('<DustSetup')
    expect(connections).not.toContain('<AiConnectCard')
    expect(connections).not.toContain('<DustConnectionRow')
  })

  it('sends a connections search to Connections and keeps Intelligence as its own section', () => {
    const tabs = source('src/renderer/src/features/settings/settings-tabs')
    const connections = keywordBlock(tabs, 'connections', 'intelligence')
    expect(connections).toEqual(
      expect.arrayContaining(['connections', 'pipedream', 'odoo', 'hubspot', 'spotlight ref', 'custom mcp'])
    )
    expect(connections.some((keyword) => keyword.includes('connections'))).toBe(true)
    expect(connections).not.toEqual(expect.arrayContaining(['plane', 'clickup']))
    expect(tabs).not.toMatch(/'(?:plane|clickup)'/)
    expect(tabs).toMatch(/id:\s*'intelligence'/)
  })
})

describe('Plane and ClickUp are not live connectors', () => {
  it('drops their IPC channels, OAuth modules and settings keys', () => {
    const ipc = source('src/shared/ipc')
    const preload = source('src/preload/index')
    expect(ipc).not.toContain('mcp:clickupConnect')
    expect(ipc).not.toContain('mcp:planeConnect')
    expect(ipc).not.toContain('mcp:clickupDiscoverDestination')
    expect(preload).not.toContain('mcpClickupConnect')
    expect(preload).not.toContain('mcpPlaneConnect')
    expect(existsSync(join(ROOT, 'src/main/mcp/clickupOAuth' + TS))).toBe(false)
    expect(existsSync(join(ROOT, 'src/main/mcp/planeOAuth' + TS))).toBe(false)
    expect(existsSync(join(ROOT, 'src/main/mcp/clickupPush' + TS))).toBe(false)
    expect(McpConnectionKindSchema.safeParse('clickup').success).toBe(false)
    expect(McpConnectionKindSchema.safeParse('plane').success).toBe(false)
    expect(McpConnectionKindSchema.safeParse('odoo').success).toBe(true)
    expect(McpConnectionKindSchema.safeParse('hubspot').success).toBe(true)
    expect(McpConnectionKindSchema.safeParse('spotlight-ref').success).toBe(true)
    expect('clickupClientId' in DEFAULT_SETTINGS).toBe(false)
    expect('planeClientId' in DEFAULT_SETTINGS).toBe(false)
  })

  it('migrates stored keys away and keeps every other setting and Polo', () => {
    const polo = {
      id: 'bidstack',
      kind: 'bidstack',
      label: 'Polo Pre-Sales',
      endpointUrl: 'https://crm.example.test/mcp'
    }
    const plan = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 8,
      clickupClientId: 'public-clickup-client',
      planeClientId: 'public-plane-client',
      temperature: 0.4,
      mcpConnections: [
        { id: 'clickup', kind: 'clickup', label: 'ClickUp' },
        polo,
        { id: 'plane', kind: 'plane', label: 'Plane' }
      ]
    })
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.applied).toContain('drop-plane-clickup')
    expect(plan.raw.clickupClientId).toBeUndefined()
    expect(plan.raw.planeClientId).toBeUndefined()
    expect(plan.raw.temperature).toBe(0.4)
    expect(plan.raw.mcpConnections).toEqual([polo])
    expect(JSON.stringify(plan.raw)).not.toContain('clickup')
    expect(JSON.stringify(plan.raw)).not.toContain('plane')
  })
})
