import { describe, expect, it } from 'vitest'
import { classifyBuiltinMcpTool } from './mcp-effects'

const hubspot = (toolName: string, annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }) =>
  classifyBuiltinMcpTool({
    source: 'builtin',
    connectionKind: 'hubspot',
    toolName,
    ...(annotations ? { annotations } : {})
  })

describe('built-in MCP effect classes', () => {
  it('a read-only connection may search, and a write stays irreversible', () => {
    expect(hubspot('search')).toBe('read')
    expect(hubspot('search_companies')).toBe('read')
    expect(hubspot('create_deal')).toBe('irreversible_write')
  })
  it('unknown tool is irreversible_write', () => {
    expect(hubspot('delete_contact')).toBe('irreversible_write')
    expect(
      classifyBuiltinMcpTool({ source: 'builtin', connectionKind: 'bidstack', toolName: 'push_meeting_recap' })
    ).toBe('irreversible_write')
    expect(classifyBuiltinMcpTool({ source: 'operator', connectionKind: 'x', toolName: 'whatever' })).toBe(
      'irreversible_write'
    )
  })
  it('readOnlyHint cannot lower a class, and a destructive hint blocks a lookup', () => {
    expect(hubspot('delete_contact', { readOnlyHint: true })).toBe('irreversible_write')
    expect(hubspot('search', { destructiveHint: true })).toBe('irreversible_write')
  })
  it('a writable connection can create a task, and a read-only one cannot', () => {
    expect(classifyBuiltinMcpTool({ source: 'builtin', connectionKind: 'bidstack', toolName: 'create_task' })).toBe(
      'reversible_write'
    )
    expect(hubspot('create_task')).toBe('irreversible_write')
  })
  it('send-like name is send', () => {
    expect(hubspot('send_note')).toBe('send')
    expect(classifyBuiltinMcpTool({ source: 'builtin', connectionKind: 'odoo', toolName: 'share_file' })).toBe('send')
  })
})
