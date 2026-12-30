import { describe, expect, it } from 'vitest'
import {
  listedHttpsServer,
  ownServersRefusal,
  policyDigest,
  readCustomMcpPolicy,
  serverKey,
  urlShapeRefusal
} from './policy'

const admin = (block: unknown): string => JSON.stringify({ customMcp: block })

describe("servers of a person's own", () => {
  const LIST = { servers: [{ url: 'https://mcp.example.com/mcp' }] }
  const rule = (company: string | null, user: string | null = null, unusable = false): string | null =>
    ownServersRefusal(readCustomMcpPolicy(company, user, unusable))

  it("stay the person's choice while no managed file says anything about tool servers", () => {
    expect(rule(null)).toBeNull()
    expect(rule('{"requireAuth":true}', '{"provider":"anthropic"}')).toBeNull()
  })

  it.each([
    ['a company that switched them off', admin({ allow: false }), null, 'customMcp.allow'],
    ['the kill switch', admin({ ...LIST, killSwitch: true }), null, 'customMcp.killSwitch'],
    ['a company list, which only the listed servers pass', admin(LIST), null, 'customMcp.serverNotListed'],
    ['a company block without a list', admin({ allow: true }), null, 'customMcp.notConfigured'],
    ['a company block that cannot be understood', admin('yes'), null, 'customMcp.invalid'],
    ['the per-user file, which may narrow', null, admin({ allow: false }), 'customMcp.notConfigured'],
    ['the kill switch of the per-user file', null, admin({ killSwitch: true }), 'customMcp.killSwitch'],
    ['a company list the per-user file narrows', admin(LIST), admin({ maxTools: 1 }), 'customMcp.serverNotListed']
  ])('are refused by %s', (_what, company, user, expected) => {
    expect(rule(company, user)).toBe(expected)
  })

  it('are refused while a company file exists that cannot be trusted or read', () => {
    expect(rule(null, null, true)).toBe('customMcp.invalid')
  })

  it('say nothing in the digest that approvals are bound to', () => {
    expect(policyDigest(readCustomMcpPolicy(null, admin({})))).toBe(policyDigest(readCustomMcpPolicy(null, null)))
  })
})

describe('custom MCP policy', () => {
  it('defaults deny everything (decision (a)), stdio and private network included', () => {
    const p = readCustomMcpPolicy(null, null)
    expect(p).toMatchObject({
      allow: false,
      deniedRule: 'customMcp.notConfigured',
      servers: null,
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
    expect(readCustomMcpPolicy(admin({ servers: [] }), admin({ allow: false }))).toMatchObject({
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
    expect(readCustomMcpPolicy(null, null, false)).toMatchObject({ deniedRule: 'customMcp.notConfigured' })
    expect(readCustomMcpPolicy(null, null, true)).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
    // Even when content survived (e.g. it failed a different validation), unusable still wins.
    expect(readCustomMcpPolicy(admin({ allow: true, servers: [] }), null, true).allow).toBe(false)
  })
})

describe('custom MCP default deny [REVIEW-B-P1-1]', () => {
  it('no admin file, or an admin block without a servers list, admits nothing: customMcp.notConfigured', () => {
    for (const p of [
      readCustomMcpPolicy(null, null),
      readCustomMcpPolicy('{}', null),
      readCustomMcpPolicy(admin({}), null),
      readCustomMcpPolicy(admin({ allow: true }), null),
      readCustomMcpPolicy(admin({ allow: true, servers: null }), null)
    ]) {
      expect(p).toMatchObject({ allow: false, deniedRule: 'customMcp.notConfigured' })
    }
  })

  it('a user file cannot supply the servers list; only an admin list admits', () => {
    const user = admin({ servers: [{ url: 'https://u.example/' }] })
    expect(readCustomMcpPolicy(null, user)).toMatchObject({ allow: false, deniedRule: 'customMcp.notConfigured' })
    expect(readCustomMcpPolicy(null, user).servers).toBeNull()
  })

  it('an admin list admits exactly its servers, and the explicit rules keep their own names', () => {
    const p = readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp' }] }), null)
    expect(p.allow).toBe(true)
    expect(listedHttpsServer(p, 'https://a.example/mcp').listed).toBe(true)
    expect(listedHttpsServer(p, 'https://b.example/mcp').listed).toBe(false)
    expect(readCustomMcpPolicy(admin({ allow: false, servers: [] }), null).deniedRule).toBe('customMcp.allow')
    expect(readCustomMcpPolicy(admin({ killSwitch: true }), null).deniedRule).toBe('customMcp.killSwitch')
  })
})

describe('custom MCP scope hygiene [REVIEW-B-P2-1]', () => {
  const url = 'https://a.example/mcp'
  it.each([
    'Sites.Read.All',
    'Files.Read.All',
    'Mail.Read.All',
    'Group.Read.All',
    'Mail.ReadWrite',
    'Files.ReadWrite.AppFolder',
    'https://graph.microsoft.com/.default',
    '.default',
    'api://x/.DEFAULT',
    'sites.read.all'
  ])('rejects scope %s in an admin list as customMcp.invalid', (scope) => {
    const p = readCustomMcpPolicy(admin({ servers: [{ url, scopes: [scope] }] }), null)
    expect(p).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
  })

  it.each([
    'Mail.Send',
    'Mail.Send.Shared',
    'Notes.Create',
    'Sites.Selected',
    'Chat.Read',
    'Calendars.Read.Shared',
    'Tasks.Read.Shared',
    'https://graph.microsoft.com/Mail.Send',
    'https://graph.microsoft.com/Mail.Read',
    'mail.read',
    'email',
    'docs.read'
  ])('rejects %s: only the exact m365 allowlist is accepted (assertAllowedM365Scope)', (scope) => {
    const p = readCustomMcpPolicy(admin({ servers: [{ url, scopes: [scope] }] }), null)
    expect(p).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
    const user = readCustomMcpPolicy(admin({ servers: [{ url }] }), admin({ servers: [{ url, scopes: [scope] }] }))
    expect(user.deniedRule).toBe('customMcp.invalid')
  })

  it.each([
    'openid',
    'profile',
    'offline_access',
    'User.Read',
    'Mail.Read',
    'Calendars.Read',
    'Files.Read'
  ])('accepts the allowlisted scope %s', (scope) => {
    expect(readCustomMcpPolicy(admin({ servers: [{ url, scopes: [scope] }] }), null).allow).toBe(true)
  })

  it('rejects them in a user list too, and accepts narrow read scopes', () => {
    const adminBlock = admin({ servers: [{ url }] })
    expect(readCustomMcpPolicy(adminBlock, admin({ servers: [{ url, scopes: ['Files.Read.All'] }] })).deniedRule).toBe(
      'customMcp.invalid'
    )
    const ok = readCustomMcpPolicy(
      admin({ servers: [{ url, scopes: ['User.Read', 'Mail.Read', 'Calendars.Read', 'Files.Read'] }] }),
      null
    )
    expect(ok.allow).toBe(true)
  })

  it('has no m365.sharePoint switch: a true value is invalid and the field is gone from the policy', () => {
    expect(readCustomMcpPolicy(admin({ m365: { enabled: true, sharePoint: true } }), null)).toMatchObject({
      deniedRule: 'customMcp.invalid'
    })
    const p = readCustomMcpPolicy(admin({ m365: { enabled: true } }), null)
    expect(p.m365).toEqual({ enabled: true })
    expect('sharePoint' in p.m365).toBe(false)
  })
})

describe('custom MCP exact URL match [REVIEW-B-P2-2]', () => {
  const p = readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp' }] }), null)
  it.each([
    'https://a.example/mcp?x=1',
    'https://a.example/mcp#f',
    'https://a.example/mcp?',
    'https://a.example/mcp#'
  ])('refuses %s while a servers list is in force', (u) => {
    expect(listedHttpsServer(p, u).listed).toBe(false)
    expect(urlShapeRefusal(p, u)).toBe('customMcp.url')
  })
  it('still admits the canonical spellings', () => {
    expect(listedHttpsServer(p, 'https://a.example/mcp/').listed).toBe(true)
    expect(urlShapeRefusal(p, 'https://a.example/mcp/')).toBeNull()
  })
  it('an admin list entry carrying a query or fragment is invalid, not silently trimmed', () => {
    expect(readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp?x=1' }] }), null).deniedRule).toBe(
      'customMcp.invalid'
    )
  })
})

describe('custom MCP per-organisation allowlist', () => {
  const sha = 'b'.repeat(64)
  const full = {
    servers: [
      { url: 'HTTPS://Mcp.Example.com:443/mcp/', tools: ['search', 'read'], scopes: ['Files.Read'] },
      { command: { path: '/opt/srv', sha256: sha.toUpperCase() } }
    ],
    killSwitch: false,
    m365: { enabled: true }
  }

  it('defaults: no server list, no kill switch, m365 off', () => {
    expect(readCustomMcpPolicy(null, null)).toMatchObject({
      servers: null,
      killSwitch: false,
      m365: { enabled: false }
    })
  })

  it('accepts servers (canonicalised), killSwitch and m365', () => {
    const p = readCustomMcpPolicy(admin(full), null, false, 'darwin')
    expect(p.allow).toBe(true)
    expect(p.servers).toEqual([
      { kind: 'url', url: 'https://mcp.example.com/mcp', tools: ['read', 'search'], scopes: ['Files.Read'] },
      { kind: 'command', path: '/opt/srv', sha256: sha, tools: null, scopes: null }
    ])
    expect(p.m365).toEqual({ enabled: true })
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
    ['m365 enabled missing', { m365: {} }],
    ['m365 sharePoint switch (removed)', { m365: { enabled: true, sharePoint: 1 } }]
  ])('malformed block fails closed as customMcp.invalid: %s', (_name, block) => {
    expect(readCustomMcpPolicy(admin(block), null)).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
  })

  it('killSwitch:true denies everything with customMcp.killSwitch, even over allow:false', () => {
    const p = readCustomMcpPolicy(admin({ killSwitch: true, allow: false }), null)
    expect(p).toMatchObject({ allow: false, killSwitch: true, deniedRule: 'customMcp.killSwitch' })
  })

  it('per-user file can set the kill switch but cannot clear it', () => {
    expect(readCustomMcpPolicy(admin({ servers: [] }), admin({ killSwitch: true }))).toMatchObject({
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
          { url: 'https://a.example/', tools: ['t1', 't2'], scopes: ['Mail.Read', 'Calendars.Read'] },
          { url: 'https://b.example/' }
        ]
      }),
      admin({
        servers: [
          { url: 'https://a.example', tools: ['t2', 't3'], scopes: ['Calendars.Read', 'Files.Read'] },
          { url: 'https://c.example/' }
        ]
      })
    )
    expect(a.servers).toEqual([{ kind: 'url', url: 'https://a.example', tools: ['t2'], scopes: ['Calendars.Read'] }])
  })

  it('a user list can narrow an admin server with no tool list, but a user tool list on it cannot widen scopes', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/' }] }),
      admin({ servers: [{ url: 'https://a.example/', tools: ['t1'], scopes: ['Mail.Read'] }] })
    )
    expect(p.servers).toEqual([{ kind: 'url', url: 'https://a.example', tools: ['t1'], scopes: ['Mail.Read'] }])
  })

  it('a user list never widens: with no admin list it supplies nothing, with an admin list it only narrows', () => {
    expect(readCustomMcpPolicy(null, admin({ servers: [{ url: 'https://u.example/' }] })).servers).toBeNull()
    expect(
      readCustomMcpPolicy(admin({ servers: [] }), admin({ servers: [{ url: 'https://u.example/' }] })).servers
    ).toEqual([])
  })

  it('user m365 can only switch off', () => {
    expect(readCustomMcpPolicy(admin({ m365: { enabled: false } }), admin({ m365: { enabled: true } })).m365).toEqual({
      enabled: false
    })
    expect(readCustomMcpPolicy(admin({ m365: { enabled: true } }), admin({ m365: { enabled: true } })).m365).toEqual({
      enabled: true
    })
    expect(readCustomMcpPolicy(admin({ m365: { enabled: true } }), admin({ m365: { enabled: false } })).m365).toEqual({
      enabled: false
    })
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
      { servers: [{ url: 'https://a.example/', scopes: ['Mail.Read'] }] },
      { servers: [{ url: 'https://a.example/' }], m365: { enabled: true } },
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

describe('admin catalog label and catalog id', () => {
  const sha = 'c'.repeat(64)

  it('parses an admin label and catalog onto the server without changing its key', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/mcp', label: '  Admin tile  ', catalog: 'spotlight-ref' }] }),
      null
    )
    expect(p.allow).toBe(true)
    expect(p.servers).toEqual([
      {
        kind: 'url',
        url: 'https://a.example/mcp',
        tools: null,
        scopes: null,
        label: 'Admin tile',
        catalog: 'spotlight-ref'
      }
    ])
    expect(serverKey(p.servers![0])).toBe('url:https://a.example/mcp')
  })

  it('parses label and catalog on a command entry the same way', () => {
    const p = readCustomMcpPolicy(
      admin({
        allowStdio: true,
        servers: [{ command: { path: '/opt/srv', sha256: sha }, label: 'Local', catalog: 'local-pin' }]
      }),
      null,
      false,
      'darwin'
    )
    expect(p.servers?.[0]).toMatchObject({
      kind: 'command',
      path: '/opt/srv',
      label: 'Local',
      catalog: 'local-pin'
    })
    expect(serverKey(p.servers![0])).toBe(`cmd:/opt/srv:${sha}`)
  })

  it.each([
    ['catalog id with a space', { url: 'https://a.example/mcp', catalog: 'Bad Id' }],
    ['catalog id too short', { url: 'https://a.example/mcp', catalog: 'a' }],
    ['label of the wrong type', { url: 'https://a.example/mcp', label: 42 }],
    ['label of 61 characters', { url: 'https://a.example/mcp', label: 'x'.repeat(61) }],
    ['blank label', { url: 'https://a.example/mcp', label: '   ' }],
    ['null label', { url: 'https://a.example/mcp', label: null }],
    ['label with a control character', { url: 'https://a.example/mcp', label: 'bad\u0007name' }],
    ['label with a bidi override', { url: 'https://a.example/mcp', label: 'spot\u202elight' }]
  ])('fails closed as customMcp.invalid: %s', (_name, server) => {
    expect(readCustomMcpPolicy(admin({ servers: [server] }), null)).toMatchObject({
      allow: false,
      deniedRule: 'customMcp.invalid'
    })
  })

  it('a user file cannot change the admin label or catalog id', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/mcp', label: 'Admin tile', catalog: 'spotlight-ref' }] }),
      admin({ servers: [{ url: 'https://a.example/mcp', label: 'User tile', catalog: 'other-name' }] })
    )
    expect(p.allow).toBe(true)
    expect(p.servers).toEqual([
      {
        kind: 'url',
        url: 'https://a.example/mcp',
        tools: null,
        scopes: null,
        label: 'Admin tile',
        catalog: 'spotlight-ref'
      }
    ])
  })

  it('keeps a label and catalog id whose text is the word bad', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/mcp', label: 'bad', catalog: 'bad' }] }),
      null
    )
    expect(p.allow).toBe(true)
    expect(p.servers?.[0]).toMatchObject({ label: 'bad', catalog: 'bad' })
  })

  it('accepts a 60 character label and a 32 character catalog id', () => {
    const label = 'n'.repeat(60)
    const catalog = `a${'b'.repeat(31)}`
    const p = readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp', label, catalog }] }), null)
    expect(p.servers?.[0]).toMatchObject({ label, catalog })
  })

  it('fails closed when the catalog id is 33 characters or uppercase', () => {
    const closed = { allow: false, deniedRule: 'customMcp.invalid' }
    const longId = `a${'b'.repeat(32)}`
    expect(
      readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp', catalog: longId }] }), null)
    ).toMatchObject(closed)
    expect(
      readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp', catalog: 'Spotlight' }] }), null)
    ).toMatchObject(closed)
  })

  it('a user file cannot add a label or catalog id the admin left off', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/mcp' }] }),
      admin({ servers: [{ url: 'https://a.example/mcp', label: 'User tile', catalog: 'user-tile' }] })
    )
    expect(p.allow).toBe(true)
    expect(p.servers?.[0]).toEqual({ kind: 'url', url: 'https://a.example/mcp', tools: null, scopes: null })
  })

  it('a user file with a malformed label fails the whole policy closed', () => {
    const p = readCustomMcpPolicy(
      admin({ servers: [{ url: 'https://a.example/mcp', label: 'Admin tile' }] }),
      admin({ servers: [{ url: 'https://a.example/mcp', label: 42 }] })
    )
    expect(p).toMatchObject({ allow: false, deniedRule: 'customMcp.invalid' })
  })

  it('a label does not change the policy digest; the built-in use does, because it decides what a server is sent', () => {
    const read = (more: object) =>
      readCustomMcpPolicy(admin({ servers: [{ url: 'https://a.example/mcp', ...more }] }), null)
    const plain = read({})
    const named = read({ label: 'Tile' })
    const used = read({ catalog: 'company-brain' })
    expect(policyDigest(named)).toBe(policyDigest(plain))
    expect(policyDigest(used)).not.toBe(policyDigest(plain))
    expect(policyDigest(used)).not.toBe(policyDigest(read({ catalog: 'spotlight-ref' })))
    for (const one of [named, used]) expect(serverKey(one.servers![0])).toBe(serverKey(plain.servers![0]))
  })
})
