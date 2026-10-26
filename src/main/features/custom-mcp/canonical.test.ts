import { describe, expect, it } from 'vitest'
import { canonicalCommand, canonicalUrl } from './canonical'

describe('canonicalUrl', () => {
  it('lowercases scheme and host, drops default port, trailing slash, query and fragment', () => {
    expect(canonicalUrl('HTTPS://MCP.Example.COM:443/Mcp/?a=1#frag')).toBe('https://mcp.example.com/Mcp')
    expect(canonicalUrl('https://mcp.example.com/')).toBe('https://mcp.example.com')
    expect(canonicalUrl('https://mcp.example.com')).toBe('https://mcp.example.com')
  })

  it('keeps a non-default port and the path case', () => {
    expect(canonicalUrl('https://mcp.example.com:8443/A/b/')).toBe('https://mcp.example.com:8443/A/b')
  })

  it('returns null for unparsable input and for credentials in the URL', () => {
    expect(canonicalUrl('not a url')).toBeNull()
    expect(canonicalUrl('https://user:pw@mcp.example.com/')).toBeNull()
  })

  it('two spellings of one endpoint compare equal', () => {
    expect(canonicalUrl('https://Mcp.Example.com:443/x/?q=1')).toBe(canonicalUrl('https://mcp.example.com/x'))
  })
})

describe('canonicalCommand', () => {
  it('is case-insensitive and separator-insensitive on win32 through the injected platform', () => {
    expect(canonicalCommand('C:\\Tools\\Server.EXE', 'win32')).toBe(canonicalCommand('c:/tools/server.exe', 'win32'))
    expect(canonicalCommand('C:\\Tools\\.\\Sub\\..\\Server.exe', 'win32')).toBe('c:\\tools\\server.exe')
  })

  it('is case-sensitive on posix', () => {
    expect(canonicalCommand('/opt/Tool', 'darwin')).not.toBe(canonicalCommand('/opt/tool', 'darwin'))
    expect(canonicalCommand('/opt/a/../Tool', 'linux')).toBe('/opt/Tool')
  })
})
