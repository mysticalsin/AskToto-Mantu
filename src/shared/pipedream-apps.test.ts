import { describe, expect, it } from 'vitest'
import { isReadOnlyMcpKind, mcpEndpointError } from './brain-connectors'
import {
  BUILTIN_MCP_KINDS,
  McpConnectionSchema,
  McpSaveConnectionPayloadSchema,
  PipedreamConnectAppPayloadSchema,
  PipedreamDisconnectAppPayloadSchema,
  PipedreamOpenAccountPayloadSchema
} from './mcp-connections'
import {
  PIPEDREAM_APP_SLUG_RE,
  PIPEDREAM_CONNECT_URL,
  PIPEDREAM_CURATED_APPS,
  PIPEDREAM_MCP_ENDPOINT,
  PIPEDREAM_OAUTH_MCP_ENDPOINT,
  PIPEDREAM_PORTAL_URL,
  buildPipedreamExtraHeaders,
  filterPipedreamApps,
  isTrustedPipedreamUrl,
  normalizePipedreamAppSlug,
  pipedreamAppAccountUrl,
  pipedreamAppDisplayName,
  prioritizePipedreamTools
} from './pipedream-apps'

describe('Pipedream MCP catalog and helpers', () => {
  it('exposes the official endpoints and 14 curated push-ready apps', () => {
    expect(PIPEDREAM_MCP_ENDPOINT).toBe('https://remote.mcp.pipedream.net')
    expect(PIPEDREAM_CONNECT_URL).toBe('https://mcp.pipedream.net')
    expect(PIPEDREAM_CURATED_APPS).toHaveLength(14)
    const slugs = PIPEDREAM_CURATED_APPS.map((app) => app.slug)
    expect(new Set(slugs).size).toBe(14)
    expect(slugs).toEqual([
      'slack',
      'notion',
      'linear',
      'hubspot',
      'salesforce',
      'jira',
      'confluence',
      'google_docs',
      'google_sheets',
      'microsoft_teams',
      'asana',
      'airtable',
      'github',
      'trello'
    ])
    for (const app of PIPEDREAM_CURATED_APPS) {
      expect(PIPEDREAM_APP_SLUG_RE.test(app.slug)).toBe(true)
      expect(app.name.length).toBeGreaterThan(0)
      expect(app.hint.length).toBeGreaterThan(0)
    }
  })

  it('normalizes valid Pipedream app slugs and rejects invalid or path-like input', () => {
    expect(normalizePipedreamAppSlug('  Slack  ')).toBe('slack')
    expect(normalizePipedreamAppSlug('Google Docs')).toBe('google_docs')
    expect(normalizePipedreamAppSlug('my-custom_app2')).toBe('my-custom_app2')
    expect(normalizePipedreamAppSlug('')).toBeNull()
    expect(normalizePipedreamAppSlug('a')).toBeNull()
    expect(normalizePipedreamAppSlug('../etc/passwd')).toBeNull()
    expect(normalizePipedreamAppSlug('bad slug!')).toBeNull()
    expect(normalizePipedreamAppSlug('a'.repeat(45))).toBeNull()
  })

  it('filters curated apps by name, slug, category, and hint', () => {
    expect(filterPipedreamApps('')).toHaveLength(14)
    expect(filterPipedreamApps('   ')).toHaveLength(14)
    expect(filterPipedreamApps('slack').map((a) => a.slug)).toEqual(['slack'])
    expect(filterPipedreamApps('crm').map((a) => a.slug)).toEqual(['hubspot', 'salesforce'])
    expect(filterPipedreamApps('spreadsheet').map((a) => a.slug)).toEqual(['google_sheets'])
    expect(filterPipedreamApps('zzz-no-app')).toEqual([])
  })

  it('builds optional Pipedream routing headers cleanly and omits empty fields', () => {
    expect(buildPipedreamExtraHeaders({})).toEqual({})
    expect(
      buildPipedreamExtraHeaders({
        projectId: ' proj_123 ',
        environment: 'production',
        externalUserId: ' user-42 ',
        apps: ['Slack', 'notion', 'slack', '../bad']
      })
    ).toEqual({
      'x-pd-project-id': 'proj_123',
      'x-pd-environment': 'production',
      'x-pd-external-user-id': 'user-42',
      'x-pd-app-slug': 'slack,notion'
    })
    expect(buildPipedreamExtraHeaders({ environment: 'staging' })).toEqual({})
  })

  it('prioritizes discovered tools matching selected apps and formats human-friendly labels', () => {
    const tools = [
      'trello-create-card',
      'notion-create-page',
      'google-docs-append-text',
      'slack-send-message',
      'generic_ping'
    ]
    const ordered = prioritizePipedreamTools(tools, ['slack', 'google_docs'])
    expect(ordered).toEqual([
      { name: 'slack-send-message', appSlug: 'slack', label: 'Slack · slack-send-message', matched: true },
      {
        name: 'google-docs-append-text',
        appSlug: 'google_docs',
        label: 'Google Docs · google-docs-append-text',
        matched: true
      },
      { name: 'trello-create-card', appSlug: 'trello', label: 'Trello · trello-create-card', matched: false },
      { name: 'notion-create-page', appSlug: 'notion', label: 'Notion · notion-create-page', matched: false },
      { name: 'generic_ping', appSlug: null, label: 'generic_ping', matched: false }
    ])
    expect(pipedreamAppDisplayName('zendesk_support')).toBe('Zendesk Support')
  })

  it('falls back cleanly to all discovered tools when no selected app matches by prefix', () => {
    const ordered = prioritizePipedreamTools(['create_note', 'send_update'], ['slack'])
    expect(ordered.map((t) => t.name)).toEqual(['create_note', 'send_update'])
    expect(ordered.every((t) => !t.matched)).toBe(true)
  })
})

describe('Pipedream MCP schema and push permissions', () => {
  it('registers pipedream as a push-enabled builtin MCP kind with HTTPS-only endpoint validation', () => {
    expect((BUILTIN_MCP_KINDS as readonly string[]).includes('pipedream')).toBe(true)
    expect(isReadOnlyMcpKind('pipedream')).toBe(false)
    expect(mcpEndpointError('pipedream', PIPEDREAM_MCP_ENDPOINT)).toBeNull()
    expect(mcpEndpointError('pipedream', 'http://remote.mcp.pipedream.net')).toMatch(/https/)
    expect(mcpEndpointError('pipedream', 'https://user:pass@remote.mcp.pipedream.net')).toMatch(/password/)
  })

  it('accepts valid pipedreamApps on McpConnectionSchema and McpSaveConnectionPayloadSchema and rejects bad slugs', () => {
    const parsedConn = McpConnectionSchema.safeParse({
      id: 'pipedream',
      kind: 'pipedream',
      label: 'Pipedream',
      endpointUrl: PIPEDREAM_MCP_ENDPOINT,
      connected: true,
      tools: ['slack-send-message'],
      extraHeaders: { 'x-pd-app-slug': 'slack,notion' },
      pipedreamApps: ['slack', 'notion']
    })
    expect(parsedConn.success).toBe(true)
    if (parsedConn.success) {
      expect(parsedConn.data.pipedreamApps).toEqual(['slack', 'notion'])
    }

    const parsedSave = McpSaveConnectionPayloadSchema.safeParse({
      connectionId: 'pipedream',
      endpointUrl: PIPEDREAM_MCP_ENDPOINT,
      apiKey: 'pd_test_key',
      extraHeaders: { 'x-pd-app-slug': 'slack' },
      label: 'Pipedream',
      pipedreamApps: ['slack', 'linear']
    })
    expect(parsedSave.success).toBe(true)

    const badSlug = McpConnectionSchema.safeParse({
      id: 'pipedream',
      kind: 'pipedream',
      label: 'Pipedream',
      pipedreamApps: ['../evil']
    })
    expect(badSlug.success).toBe(false)

    const tooMany = McpConnectionSchema.safeParse({
      id: 'pipedream',
      kind: 'pipedream',
      label: 'Pipedream',
      pipedreamApps: Array.from({ length: 17 }, (_, i) => `app_${i}`)
    })
    expect(tooMany.success).toBe(false)
  })

  it('builds trusted Pipedream portal URLs and validates OAuth MCP endpoints and payloads', () => {
    expect(PIPEDREAM_OAUTH_MCP_ENDPOINT).toBe('https://mcp.pipedream.net/v2')
    expect(PIPEDREAM_PORTAL_URL).toBe('https://mcp.pipedream.com')
    expect(mcpEndpointError('pipedream', PIPEDREAM_OAUTH_MCP_ENDPOINT)).toBeNull()
    expect(pipedreamAppAccountUrl('Slack')).toBe('https://mcp.pipedream.com/?app=slack')
    expect(pipedreamAppAccountUrl('../bad')).toBe('https://mcp.pipedream.com')
    expect(pipedreamAppAccountUrl()).toBe('https://mcp.pipedream.com')

    expect(isTrustedPipedreamUrl('https://mcp.pipedream.com/?app=slack')).toBe(true)
    expect(isTrustedPipedreamUrl('https://pipedream.com/_static/connect.html?token=ctok_1')).toBe(true)
    expect(isTrustedPipedreamUrl('https://mcp.pipedream.net/v2')).toBe(true)
    expect(isTrustedPipedreamUrl('http://mcp.pipedream.com')).toBe(false)
    expect(isTrustedPipedreamUrl('https://evil.example/pipedream.com')).toBe(false)
    expect(isTrustedPipedreamUrl('https://user:pass@mcp.pipedream.com')).toBe(false)

    expect(PipedreamConnectAppPayloadSchema.safeParse({ appSlug: 'slack' }).success).toBe(true)
    expect(PipedreamConnectAppPayloadSchema.safeParse({ appSlug: 'x' }).success).toBe(false)
    expect(PipedreamOpenAccountPayloadSchema.safeParse({}).success).toBe(true)
    expect(PipedreamOpenAccountPayloadSchema.safeParse({ appSlug: 'notion' }).success).toBe(true)
    expect(PipedreamDisconnectAppPayloadSchema.safeParse({ appSlug: 'slack' }).success).toBe(true)
  })
})
