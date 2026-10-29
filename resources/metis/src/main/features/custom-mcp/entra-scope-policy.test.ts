import { describe, expect, it } from 'vitest'
import { entraScopeBoundToServer, isEntraResourceScope } from '@shared/custom-mcp'
import { readCustomMcpPolicy } from './policy'

const admin = (block: unknown): string => JSON.stringify({ customMcp: block })
const SERVER = 'https://mcp.vendor.example/mcp'
const parse = (scopes: string[], url = SERVER) => readCustomMcpPolicy(admin({ servers: [{ url, scopes }] }), null)

describe('Entra resource scope: owner rules [REVIEW-S1213-S13-1]', () => {
  it.each([
    'https://contoso.sharepoint.com/AllSites.Read',
    'https://contoso.sharepoint.com/Mcp.Read',
    'https://contoso-df.sharepoint-df.com/Mcp.Read',
    'https://contoso.onmicrosoft.com/Mcp.Read',
    'https://vault.azure.net/user_impersonation',
    'https://management.azure.com/user_impersonation',
    'https://x.azure-api.net/Mcp.Read',
    'https://x.database.windows.net/user_impersonation',
    'https://x.cloudapp.net/Mcp.Read',
    'https://org.crm.dynamics.com/user_impersonation',
    'https://analysis.powerbi.com/Mcp.Read',
    'https://teams.microsoft.com/Mcp.Read',
    'https://api.spaces.skype.com/user_impersonation',
    'https://outlook.office.com/Mcp.Read',
    'https://outlook.office365.com/Mcp.Read',
    'https://api.office.net/Mcp.Read',
    'https://login.live.com/Mcp.Read',
    'https://outlook.com/Mcp.Read',
    'https://graph.microsoft.us/Mcp.Read',
    'https://vault.usgovcloudapi.net/Mcp.Read',
    'https://management.chinacloudapi.cn/Mcp.Read',
    'https://contoso.sharepoint.cn/Mcp.Read',
    'https://VAULT.AZURE.NET/user_impersonation',
    'https://mcp.vendor.example/Files.Read.All',
    'https://mcp.vendor.example/files.read.all',
    'https://mcp.vendor.example/Files.ReadWrite',
    'https://mcp.vendor.example/FILES.READWRITE.SHARED',
    'https://mcp.vendor.example/Mcp.default',
    'api://00000000-0000-4000-8000-000000000001/Files.ReadWrite.All',
    'api://00000000-0000-4000-8000-000000000001/Mcp.Default',
    'api://00000003-0000-0000-c000-000000000000/Mcp.Read',
    'api://00000003-0000-0FF1-CE00-000000000000/Mcp.Read'
  ])('refuses %s', (s) => {
    expect(isEntraResourceScope(s)).toBe(false)
    expect(parse([s])).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
  })
})

describe('Entra scope host binding at policy parse [REVIEW-S1213-S13-1]', () => {
  it('accepts a scope whose host equals the server host, any case', () => {
    expect(parse(['https://MCP.Vendor.Example/Mcp.Read']).allow).toBe(true)
  })
  it('accepts a sibling subdomain of the same registrable domain', () => {
    expect(parse(['https://api.vendor.example/Mcp.Read']).allow).toBe(true)
    expect(entraScopeBoundToServer('https://vendor.co.uk/Mcp.Read', 'https://mcp.vendor.co.uk/mcp')).toBe(true)
  })
  it('refuses a mismatched host', () => {
    expect(parse(['https://mcp.other.example/Mcp.Read'])).toMatchObject({ deniedRule: 'customMcp.invalid' })
    expect(entraScopeBoundToServer('https://evil.co.uk/Mcp.Read', 'https://mcp.vendor.co.uk/mcp')).toBe(false)
    expect(entraScopeBoundToServer('https://vendor.example.evil.example/Mcp.Read', SERVER)).toBe(false)
  })
  it('accepts an api:// scope only as an explicit entry on a URL server', () => {
    const api = 'api://00000000-0000-4000-8000-000000000001/Mcp.Read'
    expect(parse([api]).allow).toBe(true)
    const cmd = { command: { path: '/opt/srv', sha256: 'a'.repeat(64) }, scopes: [api] }
    expect(readCustomMcpPolicy(admin({ servers: [cmd] }), null).allow).toBe(false)
  })
  it('keeps the m365 allowlist separate and unaffected', () => {
    expect(parse(['Mail.Read', 'Files.Read', 'User.Read']).allow).toBe(true)
    expect(parse(['Mail.Send'])).toMatchObject({ deniedRule: 'customMcp.invalid' })
  })
})
