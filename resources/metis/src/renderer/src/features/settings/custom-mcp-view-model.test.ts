import { describe, expect, it } from 'vitest'
import type { CustomMcpToolView, CustomMcpView } from '@shared/custom-mcp'
import {
  buildHttpsDraft,
  describeError,
  serverActions,
  statusChip,
  customMcpSectionDesc,
  researchDisclosure,
  toggleResearchTool,
  toServerRow,
  LOCAL_PROGRAM_FORM_NOTE
} from './custom-mcp-view-model'

const ID = `cmcp-${'a'.repeat(24)}`
const tool = (name: string, over: Partial<CustomMcpToolView> = {}): CustomMcpToolView => ({
  name,
  description: 'd',
  effect: 'read',
  allowed: true,
  research: false,
  researchable: true,
  ...over
})
const view = (over: Partial<CustomMcpView> = {}): CustomMcpView => ({
  id: ID,
  label: 'Docs',
  transport: 'https',
  target: 'mcp.example.test',
  authType: 'none',
  hasSecret: false,
  state: 'enabled',
  health: 'healthy',
  tools: [],
  ...over
})

describe('statusChip', () => {
  it('maps each state to its honest chip', () => {
    expect(statusChip(view({ state: 'review' })).label).toBe('Needs review')
    expect(statusChip(view({ state: 'draft' })).label).toBe('Needs review')
    expect(statusChip(view({ state: 'enabled' })).label).toBe('On')
    expect(statusChip(view({ state: 'degraded' })).label).toBe('Degraded')
    expect(statusChip(view({ state: 'disabled' })).label).toBe('Off')
    expect(statusChip(view({ state: 'stale_catalog' })).label).toBe('Tool list changed')
    expect(statusChip(view({ state: 'probing' })).label).toBe('Checking…')
  })
  it('names the organisation rule when blocked', () => {
    const chip = statusChip(view({ state: 'policy_blocked', rule: 'customMcp.notConfigured' }))
    expect(chip.label).toBe('Blocked by your organisation')
    expect(chip.detail).toBe('customMcp.notConfigured')
    expect(statusChip(view({ state: 'policy_blocked' })).detail).toBeUndefined()
  })
  it('does not claim On while the server is failing', () => {
    expect(statusChip(view({ state: 'enabled', health: 'failing' })).label).toBe('Degraded')
  })
})

describe('toServerRow', () => {
  it('offers Use for Ask only on enabled read tools', () => {
    const row = toServerRow(
      view({
        tools: [
          tool('search_docs', { research: true }),
          tool('create_note', { effect: 'create' }),
          tool('hidden', { allowed: false })
        ]
      })
    )
    expect(row.tools.map((t) => [t.name, t.canUseForAsk, t.useForAsk])).toEqual([
      ['search_docs', true, true],
      ['create_note', false, false],
      ['hidden', false, false]
    ])
  })
  it('offers no Use for Ask for a tool main would refuse (not one query argument) (REVIEW-S1419-P3-3)', () => {
    const row = toServerRow(view({ tools: [tool('multi_arg', { researchable: false })] }))
    expect(row.tools[0].canUseForAsk).toBe(false)
  })
  it('offers no Use for Ask while the server is not on', () => {
    const row = toServerRow(view({ state: 'disabled', tools: [tool('search_docs')] }))
    expect(row.tools[0].canUseForAsk).toBe(false)
  })
  it('keeps descriptions as inert plain text', () => {
    const evil = '<img src=x onerror=alert(1)> **bold** [x](javascript:1)'
    const row = toServerRow(view({ tools: [tool('search_docs', { description: evil })] }))
    expect(row.tools[0].description).toBe(evil)
    expect(Object.keys(row.tools[0])).not.toContain('html')
  })
  it('truncates very long descriptions and strips control characters', () => {
    const row = toServerRow(view({ tools: [tool('t', { description: `a\u0000b\u202e${'x'.repeat(2000)}` })] }))
    expect(row.tools[0].description.length).toBeLessThanOrEqual(400)
    expect(row.tools[0].description).not.toMatch(/[\u0000\u202e]/)
  })
  it('exposes only hasSecret, never secret material', () => {
    const row = toServerRow({ ...view({ authType: 'bearer', hasSecret: true }), secret: 'sk-fake' } as CustomMcpView)
    expect(row.hasSecret).toBe(true)
    expect(JSON.stringify(row)).not.toContain('sk-fake')
    expect(Object.keys(row)).not.toContain('secret')
  })
  it('shows stdio as policy-managed with no editable command', () => {
    const row = toServerRow(view({ transport: 'stdio', target: 'srv' }))
    expect(row.policyManaged).toBe(true)
    expect(toServerRow(view()).policyManaged).toBe(false)
  })
})

describe('serverActions', () => {
  it('offers the right actions per state', () => {
    expect(serverActions(view({ state: 'review' }))).toEqual({
      enable: true,
      disable: false,
      refresh: true,
      remove: true
    })
    expect(serverActions(view({ state: 'enabled' }))).toEqual({
      enable: false,
      disable: true,
      refresh: true,
      remove: true
    })
    expect(serverActions(view({ state: 'disabled' })).enable).toBe(true)
    expect(serverActions(view({ state: 'stale_catalog' })).enable).toBe(true)
    expect(serverActions(view({ state: 'policy_blocked' }))).toEqual({
      enable: false,
      disable: false,
      refresh: false,
      remove: true
    })
  })
})

describe('toggleResearchTool', () => {
  it('adds and removes only listed read tools', () => {
    const v = toServerRow(view({ tools: [tool('a', { research: true }), tool('b'), tool('w', { effect: 'create' })] }))
    expect(toggleResearchTool(v, 'b', true)).toEqual(['a', 'b'])
    expect(toggleResearchTool(v, 'a', false)).toEqual([])
    expect(toggleResearchTool(v, 'w', true)).toEqual(['a'])
    expect(toggleResearchTool(v, 'unknown', true)).toEqual(['a'])
  })
})

describe('researchDisclosure (REVIEW-S1419-P2-3)', () => {
  it('says the typed question leaves the device to this server, and that meetings do not', () => {
    const text = researchDisclosure(
      toServerRow(view({ label: 'Docs', target: 'mcp.example.test', tools: [tool('a')] }))
    )
    expect(text).toContain('sends the question you type in Ask')
    expect(text).toContain('Docs (mcp.example.test)')
    expect(text).toContain('never sent')
  })
  it('shows nothing when no tool can take the opt-in', () => {
    expect(researchDisclosure(toServerRow(view({ tools: [tool('w', { effect: 'create' })] })))).toBeNull()
    expect(researchDisclosure(toServerRow(view({ state: 'disabled', tools: [tool('a')] })))).toBeNull()
  })
})

describe('buildHttpsDraft', () => {
  it('builds an https draft and carries the secret only in the payload', () => {
    const r = buildHttpsDraft({ label: ' Docs ', url: 'https://mcp.example.test/mcp', auth: 'bearer', secret: 'tok' })
    expect(r).toEqual({
      ok: true,
      payload: {
        label: 'Docs',
        transport: { kind: 'https', url: 'https://mcp.example.test/mcp' },
        auth: { type: 'bearer' },
        secret: 'tok'
      }
    })
  })
  it('omits the secret for no-auth and rejects non-https or empty input', () => {
    const none = buildHttpsDraft({ label: 'x', url: 'https://mcp.example.test/', auth: 'none', secret: 'ignored' })
    expect(none.ok && 'secret' in none.payload).toBe(false)
    expect(buildHttpsDraft({ label: 'x', url: 'http://mcp.example.test/', auth: 'none', secret: '' }).ok).toBe(false)
    expect(buildHttpsDraft({ label: '', url: 'https://a.example.test/', auth: 'none', secret: '' }).ok).toBe(false)
    expect(buildHttpsDraft({ label: 'x', url: 'https://a.example.test/', auth: 'bearer', secret: '' }).ok).toBe(false)
  })
})

describe('the add-server form note', () => {
  it('does not say an organisation has to set up the web address', () => {
    expect(LOCAL_PROGRAM_FORM_NOTE).toBe(
      'Add a web address here. A program on this computer is not added from this form.'
    )
    expect(LOCAL_PROGRAM_FORM_NOTE).not.toMatch(/organisation/)
  })
})

describe('Servers you add', () => {
  it('does not say a question is sent when no server has been added', () => {
    expect(customMcpSectionDesc(0)).toBe(
      'Research sources you add yourself. Nothing is used until you look at what the server can do and turn it on. Your organisation can block a server. Nothing is sent until you add a server.'
    )
    expect(customMcpSectionDesc(0)).not.toContain('question you type is sent')
  })

  it('says only the typed question is sent once a server exists', () => {
    expect(customMcpSectionDesc(1)).toContain('Only the question you type is sent.')
  })
})

describe('describeError', () => {
  it('maps closed refusal codes to fixed copy, never echoing input', () => {
    expect(describeError({ ok: false, error: 'policy_blocked', rule: 'customMcp.notConfigured' })).toContain(
      'customMcp.notConfigured'
    )
    expect(describeError({ ok: false, error: 'tls_inspection' })).toMatch(/certificate/i)
    expect(describeError({ ok: false, error: 'auth_required', status: 'expired' })).toMatch(/sign in/i)
  })
})
