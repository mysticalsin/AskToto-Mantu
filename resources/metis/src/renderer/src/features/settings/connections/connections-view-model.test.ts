import { describe, expect, it } from 'vitest'
import type { CustomMcpToolView, CustomMcpView } from '@shared/custom-mcp'
import type { McpConnection } from '@shared/mcp-connections'
import type { M365StatusViewDto } from '@shared/m365'
import type { CoachSourceStatus } from '@shared/live-coach/sources'
import { connectionRows, publicHost, type ConnectionStores, type OperatorServerInput } from './connections-view-model'

const KEY = 'ab'.repeat(12)
const ID = `cmcp-${KEY}`
const MAIL = `cmcp-${'cd'.repeat(12)}`

function tool(name: string, over: Partial<CustomMcpToolView> = {}): CustomMcpToolView {
  return { name, description: 'd', effect: 'read', allowed: true, research: false, researchable: true, ...over }
}

function custom(over: Partial<CustomMcpView> & { catalogId?: string } = {}): CustomMcpView {
  return {
    id: ID,
    label: 'Deals',
    transport: 'https',
    target: 'mcp.example.test',
    authType: 'none',
    hasSecret: false,
    state: 'enabled',
    health: 'healthy',
    tools: [tool('search')],
    ...over
  }
}

function builtin(over: Partial<McpConnection> = {}): McpConnection {
  return {
    id: 'clickup',
    kind: 'clickup',
    label: 'ClickUp',
    endpointUrl: 'https://user:s3cret@mcp.clickup.test/mcp?token=1',
    connected: true,
    tools: ['create_task'],
    extraHeaders: {},
    ...over
  }
}

function stores(over: Partial<ConnectionStores> = {}): ConnectionStores {
  return {
    mcpConnections: [],
    custom: [],
    m365: null,
    operator: [],
    coachSources: [],
    settings: { liveCoach: true, liveCoachSources: {}, managedKeys: [] },
    ...over
  }
}

const clickupSource: CoachSourceStatus = {
  id: 'clickup',
  label: 'ClickUp',
  role: 'action',
  slot: false,
  connected: true,
  allowed: false,
  note: 'ready',
  pushTool: 'clickup_create_task'
}

describe('connection rows', () => {
  it('lists one row per store and does not repeat a built-in that is also a coach source', () => {
    const rows = connectionRows(
      stores({
        mcpConnections: [builtin(), builtin({ id: 'plane', kind: 'plane', label: 'Plane' }), builtin()],
        custom: [custom()],
        m365: { status: 'connected', grantedScopes: ['Mail.Read'] },
        operator: [{ id: 'hubspot', kind: 'crm', label: 'HubSpot', tools: ['search'] }],
        coachSources: [clickupSource, { ...clickupSource, id: 'plane' }]
      })
    )
    expect(rows.map((row) => row.id)).toEqual(['clickup', 'plane', ID, 'm365', 'operator:hubspot'])
    expect(rows.filter((row) => row.id === 'clickup')).toHaveLength(1)
    const clickup = rows[0]!
    expect(clickup.ask).toBeNull()
    expect(clickup.coach).toMatchObject({ on: false, disabled: false, locked: false, reason: null })
    expect(clickup.coachSourceId).toBe('clickup')
    expect(clickup.target).toBe('mcp.clickup.test')
    expect(JSON.stringify(clickup)).not.toMatch(/s3cret|token=1/)
    expect(rows.find((row) => row.kind === 'custom')?.ask).not.toBeNull()
    expect(rows.find((row) => row.kind === 'custom')?.coach).not.toBeNull()
    expect(rows.find((row) => row.kind === 'm365')).toMatchObject({ ask: null, coach: null, removable: true })
    expect(rows.find((row) => row.kind === 'operator')).toMatchObject({
      ask: null,
      coach: null,
      removable: false,
      status: 'Managed by Operator'
    })
  })

  it('flags the catalog-bound Spotlight registration and labels it from that registration', () => {
    const named = custom({
      label: 'Field notes',
      transport: 'stdio',
      target: 'C:\\Users\\owner\\spotlight.exe',
      catalogId: 'spotlight-ref'
    })
    const [row] = connectionRows(stores({ custom: [named] }))
    expect(row).toMatchObject({
      name: 'Field notes',
      coachSlot: true,
      coachSourceId: 'spotlight-ref',
      target: 'This device',
      catalogId: 'spotlight-ref'
    })
    expect(JSON.stringify(row)).not.toMatch(/Users|spotlight\.exe/)
    const lookalike = connectionRows(stores({ custom: [custom({ label: 'Spotlight Ref' })] }))[0]!
    expect(lookalike.coachSlot).toBe(false)
    expect(lookalike.coachSourceId).toBe(ID)
  })

  it('puts Ask only on a custom read connection and Coach on custom and built-in rows', () => {
    const read = connectionRows(stores({ custom: [custom()] }))[0]!
    expect(read.ask).toMatchObject({ on: false, disabled: false })
    expect(read.researchableTools).toEqual(['search'])
    const bothOn = connectionRows(
      stores({
        custom: [custom({ tools: [tool('search', { research: true }), tool('lookup', { research: true })] })],
        settings: { liveCoach: true, liveCoachSources: { [ID]: true }, managedKeys: [] }
      })
    )[0]!
    expect(bothOn.ask?.on).toBe(true)
    expect(bothOn.coach?.on).toBe(true)
    const partial = connectionRows(
      stores({ custom: [custom({ tools: [tool('search'), tool('lookup', { research: true })] })] })
    )[0]!
    expect(partial.ask?.on).toBe(false)
    expect(partial.researchableTools).toEqual(['search', 'lookup'])
    const writeOnly = connectionRows(stores({ custom: [custom({ tools: [tool('add', { effect: 'create' })] })] }))[0]!
    expect(writeOnly.ask).toBeNull()
    expect(writeOnly.coach).not.toBeNull()
    expect(writeOnly.coach?.disabled).toBe(true)
    const draft = connectionRows(stores({ custom: [custom({ state: 'review' })] }))[0]!
    expect(draft.status).toBe('Needs review')
    expect(draft.ask?.disabled).toBe(true)
    expect(draft.linked).toBe(false)
    const off = connectionRows(stores({ custom: [custom({ state: 'disabled' })] }))[0]!
    expect(off.status).toBe('Off')
    expect(off.linked).toBe(true)
  })

  it('still lists the other stores when the coach source list failed or is empty', () => {
    const base = {
      mcpConnections: [
        builtin({ id: 'bidstack', kind: 'bidstack' as const, label: 'Polo Pre-Sales', connected: false })
      ],
      custom: [custom({ state: 'degraded', health: 'failing' as const })],
      m365: { status: 'expired' as const, grantedScopes: [] },
      operator: [{ id: 'notion', kind: 'notes', label: 'Notion', tools: [] }]
    }
    for (const coachSources of [null, [] as CoachSourceStatus[]]) {
      const rows = connectionRows(stores({ ...base, coachSources }))
      expect(rows.map((row) => row.kind)).toEqual(['builtin', 'custom', 'm365', 'operator'])
      expect(rows[0]).toMatchObject({ name: 'Polo Pre-Sales', status: 'Off', ask: null })
      expect(rows[0]?.coach?.disabled).toBe(true)
      expect(rows[1]?.status).toBe('Degraded')
      expect(rows[2]).toMatchObject({ status: 'Needs review', ask: null, coach: null, removable: true })
    }
  })

  it('locks the Coach chip when live coach sources are managed', () => {
    const row = connectionRows(
      stores({
        mcpConnections: [builtin()],
        settings: { liveCoach: true, liveCoachSources: { clickup: true }, managedKeys: ['liveCoachSources'] }
      })
    )[0]!
    expect(row.coach).toMatchObject({ on: true, locked: true, disabled: true, reason: null })
    const off = connectionRows(
      stores({
        custom: [custom()],
        settings: { liveCoach: false, liveCoachSources: {}, managedKeys: [] }
      })
    )[0]!
    expect(off.coach).toMatchObject({ disabled: true, locked: false, reason: 'coach-off' })
  })

  it('drops malformed rows and never shows a path, secret or unsafe label', () => {
    const rows = connectionRows(
      stores({
        mcpConnections: [{ ...builtin(), id: '../x' } as McpConnection],
        custom: [
          custom({ id: 'not-an-id' }),
          {
            ...custom({ label: 'Deals\u202ezzz', target: 'user@mcp.example.test/secret' }),
            tools: undefined,
            secret: 'hunter2'
          } as CustomMcpView
        ],
        m365: { status: 'not_connected', grantedScopes: undefined as unknown as string[] } as M365StatusViewDto,
        operator: [
          { id: '../etc', kind: 'x', label: 'Bad', tools: ['a'] },
          { id: '', kind: 'x', label: 'Empty', tools: [] },
          { id: 'ok', kind: 'x', label: 'Ok', tools: undefined } as unknown as OperatorServerInput
        ]
      })
    )
    expect(rows.map((row) => row.id)).toEqual([ID, 'operator:ok'])
    expect(JSON.stringify(rows)).not.toMatch(/hunter2|\/secret|etc|\u202e/)
    expect(rows[0]?.name).toBe('Dealszzz')
    expect(rows[0]?.target).toBe('')
    expect(rows[1]?.tools).toEqual([])
    expect(() =>
      connectionRows(stores({ mcpConnections: undefined as never, custom: undefined as never }))
    ).not.toThrow()
  })

  it('caps the list and shows blocked, degraded and policy states', () => {
    const many = Array.from({ length: 41 }, (_, index) =>
      custom({ id: `cmcp-${index.toString(16).padStart(24, '0')}`, label: `S${index}` })
    )
    expect(connectionRows(stores({ custom: many }))).toHaveLength(40)
    const blocked = connectionRows(
      stores({
        custom: [custom({ state: 'policy_blocked', rule: 'customMcp.serverNotListed', health: 'failing' })],
        m365: { status: 'blocked_by_policy', grantedScopes: [] }
      })
    )
    expect(blocked[0]).toMatchObject({ status: 'Blocked by your organisation', rule: 'customMcp.serverNotListed' })
    expect(blocked[1]?.status).toBe('Blocked by your organisation')
    const failing = connectionRows(stores({ custom: [custom({ health: 'failing' })] }))[0]!
    expect(failing.status).toBe('Degraded')
    expect(publicHost('http://localhost:4001/mcp')).toBe('localhost')
    expect(publicHost('not a url')).toBe('')
    expect(publicHost('file:///etc/passwd')).toBe('')
  })

  it('omits Microsoft 365 until there is a connection to show', () => {
    expect(connectionRows(stores({ m365: { status: 'not_configured', grantedScopes: [] } }))).toEqual([])
    expect(connectionRows(stores({ m365: { status: 'not_connected', grantedScopes: [] } }))).toEqual([])
    const consent = connectionRows(stores({ m365: { status: 'needs_admin_consent', grantedScopes: ['Files.Read'] } }))
    expect(consent[0]).toMatchObject({ status: 'Needs review', tools: ['Files.Read'], removable: true, linked: false })
  })
})
