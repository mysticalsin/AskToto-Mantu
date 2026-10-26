import { describe, expect, it } from 'vitest'
import { policyDigest, readCustomMcpPolicy } from './policy'

const admin = (block: unknown): string => JSON.stringify({ customMcp: block })

describe('custom MCP policy', () => {
  it('defaults deny stdio and private network', () => {
    const p = readCustomMcpPolicy(null, null)
    expect(p).toMatchObject({
      allow: true,
      allowStdio: false,
      allowPrivateNetwork: false,
      allowedHosts: null,
      maxTools: 64
    })
    expect(readCustomMcpPolicy('{}', '{}').allowStdio).toBe(false)
  })

  it('malformed customMcp block fails closed naming customMcp.invalid', () => {
    expect(readCustomMcpPolicy(admin('yes'), null)).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
    expect(readCustomMcpPolicy(admin({ allowStdio: 'true' }), null)).toMatchObject({ deniedRule: 'customMcp.invalid' })
    expect(readCustomMcpPolicy('{not json', null)).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
    expect(readCustomMcpPolicy(admin({ stdioExecutables: [{ path: '/x', sha256: 'zz' }] }), null).allow).toBe(false)
    expect(readCustomMcpPolicy(null, admin(7)).allow).toBe(false)
  })

  it('admin policy can grant stdio with a pinned executable', () => {
    const sha = 'a'.repeat(64)
    const p = readCustomMcpPolicy(
      admin({ allowStdio: true, stdioExecutables: [{ path: '/opt/x', sha256: sha }] }),
      null
    )
    expect(p.allowStdio).toBe(true)
    expect(p.stdioExecutables).toEqual([{ path: '/opt/x', sha256: sha }])
  })

  it('user managed file cannot grant allowStdio or private networks', () => {
    const p = readCustomMcpPolicy(null, admin({ allowStdio: true, allowPrivateNetwork: true, allowedHosts: null }))
    expect(p.allowStdio).toBe(false)
    expect(p.allowPrivateNetwork).toBe(false)
  })

  it('user file can restrict allow:false and narrow hosts', () => {
    expect(readCustomMcpPolicy(null, admin({ allow: false }))).toMatchObject({
      allow: false,
      deniedRule: 'customMcp.allow'
    })
    const p = readCustomMcpPolicy(
      admin({ allowedHosts: ['a.example', 'b.example'] }),
      admin({ allowedHosts: ['b.example', 'c.example'] })
    )
    expect(p.allowedHosts).toEqual(['b.example'])
  })

  it('maxTools clamps to 64', () => {
    expect(readCustomMcpPolicy(admin({ maxTools: 500 }), null).maxTools).toBe(64)
    expect(readCustomMcpPolicy(admin({ maxTools: 10 }), admin({ maxTools: 3 })).maxTools).toBe(3)
  })

  it('digest changes when a grant changes', () => {
    const a = policyDigest(readCustomMcpPolicy(null, null))
    const b = policyDigest(readCustomMcpPolicy(admin({ allowPrivateNetwork: true }), null))
    expect(a).not.toBe(b)
    expect(a).toBe(policyDigest(readCustomMcpPolicy(null, null)))
  })

  it('G63-3: an admin file that is present but unusable denies; an absent one does not', () => {
    expect(readCustomMcpPolicy(null, null, false).allow).toBe(true)
    expect(readCustomMcpPolicy(null, null, true)).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
    // Even when content survived (e.g. it failed a different validation), unusable still wins.
    expect(readCustomMcpPolicy(admin({ allow: true }), null, true).allow).toBe(false)
  })
})

describe('custom MCP per-organisation allowlist', () => {
  const sha = 'b'.repeat(64)
  const full = {
    servers: [
      { url: 'HTTPS://Mcp.Example.com:443/mcp/?x=1', tools: ['search', 'read'], scopes: ['docs.read'] },
      { command: { path: '/opt/srv', sha256: sha.toUpperCase() } }
    ],
    killSwitch: false,
    m365: { enabled: true, sharePoint: false }
  }

  it('defaults: no server list, no kill switch, m365 off', () => {
    expect(readCustomMcpPolicy(null, null)).toMatchObject({
      servers: null,
      killSwitch: false,
      m365: { enabled: false, sharePoint: false }
    })
  })

  it('accepts servers (canonicalised), killSwitch and m365', () => {
    const p = readCustomMcpPolicy(admin(full), null, false, 'darwin')
    expect(p.allow).toBe(true)
    expect(p.servers).toEqual([
      { kind: 'url', url: 'https://mcp.example.com/mcp', tools: ['read', 'search'], scopes: ['docs.read'] },
      { kind: 'command', path: '/opt/srv', sha256: sha, tools: null, scopes: null }
    ])
    expect(p.m365).toEqual({ enabled: true, sharePoint: false })
  })

  it('sharePoint only counts when m365 is enabled', () => {
    expect(readCustomMcpPolicy(admin({ m365: { enabled: false, sharePoint: true } }), null).m365).toEqual({
      enabled: false,
      sharePoint: false
    })
  })

  it.each([
    ['servers not an array', { servers: 'x' }],
    [
      'entry with both url and command',
      { servers: [{ url: 'https://a.example/', command: { path: '/x', sha256: sha } }] }
    ],
    ['entry with neither', { servers: [{}] }],
    ['http url', { servers: [{ url: 'http://a.example/' }] }],
    ['url with credentials', { servers: [{ url: 'https://u:p@a.example/' }] }],
    ['bad command hash', { servers: [{ command: { path: '/x', sha256: 'zz' } }] }],
    ['tools not strings', { servers: [{ url: 'https://a.example/', tools: [1] }] }],
    ['scopes not array', { servers: [{ url: 'https://a.example/', scopes: 'x' }] }],
    ['killSwitch not boolean', { killSwitch: 'yes' }],
    ['m365 not object', { m365: true }],
    ['m365 enabled missing', { m365: { sharePoint: true } }],
    ['m365 sharePoint not boolean', { m365: { enabled: true, sharePoint: 1 } }]
  ])('malformed block fails closed as customMcp.invalid: %s', (_name, block) => {
    expect(readCustomMcpPolicy(admin(block), null)).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
  })

  it('killSwitch:true denies everything with customMcp.killSwitch, even over allow:false', () => {
    const p = readCustomMcpPolicy(admin({ killSwitch: true, allow: false }), null)
    expect(p).toMatchObject({ allow: false, killSwitch: true, deniedRule: 'customMcp.killSwitch' })
  })

  it('per-user file can set the kill switch but cannot clear it', () => {
    expect(readCustomMcpPolicy(null, admin({ killSwitch: true }))).toMatchObject({
      allow: false,
      killSwitch: true,
      deniedRule: 'customMcp.killSwitch'
    })
    expect(readCustomMcpPolicy(admin({ killSwitch: true }), admin({ killSwitch: false })).killSwitch).toBe(true)
    expect(readCustomMcpPolicy(admin({ killSwitch: true }), admin({ allow: false })).deniedRule).toBe(
      'customMcp.killSwitch'
    )
  })

  it('per-user file can only narrow servers, tools and scopes', () => {
    const a = readCustomMcpPolicy(
      admin({
        servers: [
          { url: 'https://a.example/', tools: ['t1', 't2'], scopes: ['s1', 's2'] },
          { url: 'https://b.example/' }
        ]
      }),
      admin({
        servers: [
          { url: 'https://a.example', tools: ['t2', 't3'], scopes: ['s2', 's3'] },
          { url: 'https://c.example/' }
        ]
      })
    )
    expect(a.servers).toEqual([{ kind: 'url', url: 'https://a.example', tools: ['t2'], scopes: ['s2'] }])
  })

  it('a user list can narrow an admin server with no tool list, but a user tool list on it cannot widen scopes', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/' }] }),
      admin({ servers: [{ url: 'https://a.example/', tools: ['t1'], scopes: ['s1'] }] })
    )
    expect(p.servers).toEqual([{ kind: 'url', url: 'https://a.example', tools: ['t1'], scopes: ['s1'] }])
  })

  it('a user list under an admin with no list restricts to the user list; never widens when admin lists', () => {
    expect(readCustomMcpPolicy(null, admin({ servers: [{ url: 'https://u.example/' }] })).servers).toEqual([
      { kind: 'url', url: 'https://u.example', tools: null, scopes: null }
    ])
    expect(
      readCustomMcpPolicy(admin({ servers: [] }), admin({ servers: [{ url: 'https://u.example/' }] })).servers
    ).toEqual([])
  })

  it('user m365 can only switch off', () => {
    expect(
      readCustomMcpPolicy(admin({ m365: { enabled: false } }), admin({ m365: { enabled: true, sharePoint: true } }))
        .m365
    ).toEqual({ enabled: false, sharePoint: false })
    expect(
      readCustomMcpPolicy(
        admin({ m365: { enabled: true, sharePoint: true } }),
        admin({ m365: { enabled: true, sharePoint: false } })
      ).m365
    ).toEqual({ enabled: true, sharePoint: false })
    expect(
      readCustomMcpPolicy(admin({ m365: { enabled: true, sharePoint: true } }), admin({ m365: { enabled: false } }))
        .m365
    ).toEqual({ enabled: false, sharePoint: false })
  })

  it('a malformed user servers list fails closed', () => {
    expect(readCustomMcpPolicy(null, admin({ servers: 3 }))).toMatchObject({ deniedRule: 'customMcp.invalid' })
  })

  it('command pins compare case-insensitively on win32 through the injected platform', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ command: { path: 'C:\\Srv\\A.exe', sha256: sha } }] }),
      admin({ servers: [{ command: { path: 'c:/srv/a.EXE', sha256: sha } }] }),
      false,
      'win32'
    )
    expect(p.servers).toHaveLength(1)
  })

  it('policyDigest covers servers, tools, scopes, killSwitch and m365', () => {
    const base = policyDigest(readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/' }] }), null))
    const variants = [
      { servers: [{ url: 'https://b.example/' }] },
      { servers: [{ url: 'https://a.example/', tools: ['t'] }] },
      { servers: [{ url: 'https://a.example/', scopes: ['s'] }] },
      { servers: [{ url: 'https://a.example/' }], m365: { enabled: true } },
      { servers: [{ url: 'https://a.example/' }], m365: { enabled: true, sharePoint: true } },
      { servers: [{ url: 'https://a.example/' }], killSwitch: true },
      {}
    ]
    const digests = variants.map((v) => policyDigest(readCustomMcpPolicy(admin(v), null)))
    expect(new Set([base, ...digests]).size).toBe(variants.length + 1)
    // order-insensitive
    expect(
      policyDigest(readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/', tools: ['x', 'y'] }] }), null))
    ).toBe(
      policyDigest(readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example', tools: ['y', 'x'] }] }), null))
    )
  })
})
