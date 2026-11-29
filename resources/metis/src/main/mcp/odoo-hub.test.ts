import { describe, expect, it, vi } from 'vitest'
import { ODOO_CONNECTION_ID, ODOO_HUB_CATALOG } from '@shared/odoo-mcp'
import { createOdooHub, type OdooConfirmRequest, type OdooSecretStore } from './odoo-hub'

const SECRET = 'super-secret-odoo-key'
const INPUT = {
  baseUrl: 'https://mycompany.example.com',
  database: 'mycompany',
  login: 'demo',
  credential: SECRET
}

function memoryStore(initial?: string): { store: OdooSecretStore; read: () => string | null } {
  let value = initial ?? null
  return {
    read: () => value,
    store: {
      get: () => value,
      set: (_id, next) => {
        value = next
      },
      clear: () => {
        value = null
        return true
      }
    }
  }
}

function jsonFetch(result: unknown = { jsonrpc: '2.0', id: 1, result: 7 }) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetchImpl, calls }
}

function bodyOf(init?: RequestInit): unknown {
  return JSON.parse(String(init?.body))
}

describe('Odoo hub', () => {
  it('lists the catalog with no secret, no network, and no policy', () => {
    const fetchImpl = vi.fn(() => {
      throw new Error('fetch must not be called')
    }) as typeof fetch
    const hub = createOdooHub({
      fetch: fetchImpl,
      secrets: { get: () => { throw new Error(SECRET) }, set: () => undefined, clear: () => false },
      confirm: () => { throw new Error(SECRET) }
    })
    expect(hub.catalog()).toEqual(ODOO_HUB_CATALOG)
    expect(hub.catalog().adminListed).toBe(true)
    expect(hub.catalog().userConnectable).toBe(true)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(JSON.stringify(hub.catalog())).not.toContain(SECRET)
  })

  it('tests a credential without storing it and connects it into the encrypted store', async () => {
    const { fetchImpl, calls } = jsonFetch()
    const { store, read } = memoryStore()
    const audits: unknown[] = []
    const hub = createOdooHub({
      fetch: fetchImpl,
      secrets: store,
      confirm: () => Promise.reject(new Error('confirm must not be called')),
      audit: (event, detail) => audits.push({ event, detail })
    })

    const tested = await hub.test(INPUT)
    expect(tested).toEqual({ ok: true, uid: 7 })
    expect(read()).toBeNull()
    expect(hub.status()).toEqual({ connected: false })
    expect(calls[0]?.url).toBe('https://mycompany.example.com/jsonrpc')
    expect(calls[0]?.url).not.toContain(SECRET)

    const connected = await hub.connect({ ...INPUT, baseUrl: '  https://mycompany.example.com/odoo  ' })
    expect(connected).toEqual({
      ok: true,
      status: { connected: true, host: 'mycompany.example.com', database: 'mycompany', login: 'demo', uid: 7 }
    })
    expect(JSON.stringify(connected)).not.toContain(SECRET)
    const stored = JSON.parse(read() ?? '{}') as { credential?: string; v?: number }
    expect(stored.v).toBe(1)
    expect(stored.credential).toBe(SECRET)
    expect(store.get(ODOO_CONNECTION_ID)).toBe(read())
    expect(audits).toEqual([
      { event: 'mcp.connected', detail: { connectionId: 'odoo', tools: ODOO_HUB_CATALOG.operations.length } }
    ])
    expect(JSON.stringify(audits)).not.toContain(SECRET)
    expect(JSON.stringify(audits)).not.toContain('mycompany')
  })

  it(
    'does not store a credential when authenticate fails, and hides a store error that echoes the secret',
    async () => {
    const refused = jsonFetch({ jsonrpc: '2.0', id: 1, result: false })
    const { store, read } = memoryStore()
    const hub = createOdooHub({
      fetch: refused.fetchImpl,
      secrets: store,
      confirm: async () => ({ confirmed: true, argsHash: '' })
    })
    const failed = await hub.connect(INPUT)
    expect(failed.ok).toBe(false)
    expect(read()).toBeNull()

    const leaking = jsonFetch()
    const leaky = createOdooHub({
      fetch: leaking.fetchImpl,
      secrets: {
        get: () => null,
        set: () => { throw new Error(`disk ${SECRET}`) },
        clear: () => true
      },
      confirm: async () => ({ confirmed: true, argsHash: '' })
    })
    const stored = await leaky.connect(INPUT)
    expect(stored.ok).toBe(false)
    if (!stored.ok) {
      expect(stored.error.code).toBe('store-failed')
      expect(JSON.stringify(stored)).not.toContain(SECRET)
    }

    const known = createOdooHub({
      fetch: jsonFetch().fetchImpl,
      secrets: {
        get: () => null,
        set: () => { throw new Error('Encryption is unavailable on this machine.') },
        clear: () => true
      },
      confirm: async () => ({ confirmed: true, argsHash: '' })
    })
    const passthrough = await known.connect(INPUT)
    expect(passthrough).toEqual({
      ok: false,
      error: { code: 'store-failed', message: 'Encryption is unavailable on this machine.' }
    })
  })

  it('does not call the network for a bad URL, and treats a corrupt secret as disconnected', async () => {
    const fetchImpl = vi.fn(() => { throw new Error('fetch must not be called') }) as typeof fetch
    const { store } = memoryStore()
    const hub = createOdooHub({
      fetch: fetchImpl,
      secrets: store,
      confirm: async () => ({ confirmed: false, argsHash: '' })
    })
    const result = await hub.connect({ ...INPUT, baseUrl: 'http://mycompany.example.com' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('bad-url')
    expect(fetchImpl).not.toHaveBeenCalled()

    const corrupt = createOdooHub({
      fetch: fetchImpl,
      secrets: { get: () => '%%%', set: () => undefined, clear: () => true },
      confirm: async () => ({ confirmed: false, argsHash: '' })
    })
    expect(corrupt.status()).toEqual({ connected: false })
    const call = await corrupt.call({ opId: 'odoo.common.version' })
    expect(call.ok).toBe(false)
    if (!call.ok) expect(call.error.code).toBe('not-connected')
  })

  it('reads version and search_read without a confirm card, and caps search_read', async () => {
    const { fetchImpl, calls } = jsonFetch({ jsonrpc: '2.0', id: 1, result: { server_version: '18.0' } })
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const confirm = vi.fn(async (_request: OdooConfirmRequest) => ({ confirmed: true, argsHash: '' }))
    const hub = createOdooHub({ fetch: fetchImpl, secrets: memoryStore(saved).store, confirm })
    const version = await hub.call({ opId: 'odoo.common.version' })
    expect(version).toEqual({ ok: true, result: { server_version: '18.0' } })
    expect(String(calls[0]?.init?.body)).not.toContain(SECRET)
    expect(confirm).not.toHaveBeenCalled()

    calls.length = 0
    const listed = await hub.call({
      opId: 'odoo.object.search_read',
      args: { model: 'res.partner', domain: [['name', '=', 'Acme']], fields: ['name'] }
    })
    expect(listed.ok).toBe(true)
    expect(bodyOf(calls[0]?.init)).toEqual({
      jsonrpc: '2.0',
      method: 'call',
      id: 1,
      params: {
        service: 'object',
        method: 'execute_kw',
        args: [
          'mycompany',
          7,
          SECRET,
          'res.partner',
          'search_read',
          [[['name', '=', 'Acme']]],
          { fields: ['name'], limit: 20 }
        ]
      }
    })
    expect(calls[0]?.url).not.toContain(SECRET)
    expect(calls[0]?.init?.redirect).toBe('manual')
    expect(confirm).not.toHaveBeenCalled()
  })

  it(
    'refuses a write until the user confirms, then sends it once and drops a reply that echoes the credential',
    async () => {
    const { fetchImpl, calls } = jsonFetch({ jsonrpc: '2.0', id: 1, result: 4 })
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const seen: OdooConfirmRequest[] = []
    let confirmed = false
    const hub = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async (request) => {
        seen.push(request)
        expect(calls).toHaveLength(0)
        return { confirmed, argsHash: request.argsHash }
      }
    })
    const args = {
      model: 'res.partner',
      values: { name: 'Acme Private', note: SECRET, active: true }
    }
    const declined = await hub.call({ opId: 'odoo.object.create', args, ownerWebContentsId: 41 })
    expect(declined).toEqual({
      ok: false,
      error: { code: 'confirm-declined', message: 'The change was not confirmed.' }
    })
    expect(calls).toHaveLength(0)
    expect(seen[0]?.details).toEqual([
      { label: 'Operation', value: 'Create an Odoo record' },
      { label: 'Model', value: 'res.partner' },
      { label: 'Values', value: 'name=Acme Private, note=[redacted], active=true' }
    ])
    expect(JSON.stringify(seen)).not.toContain(SECRET)

    confirmed = true
    const created = await hub.call({ opId: 'odoo.object.create', args, ownerWebContentsId: 41 })
    expect(created).toEqual({ ok: true, result: 4 })
    expect(calls).toHaveLength(1)
    expect(bodyOf(calls[0]?.init)).toMatchObject({
      params: {
        service: 'object',
        method: 'execute_kw',
        args: [
          'mycompany',
          7,
          SECRET,
          'res.partner',
          'create',
          [{ name: 'Acme Private', note: SECRET, active: true }]
        ]
      }
    })

    const echoing = jsonFetch({ jsonrpc: '2.0', id: 1, result: { note: SECRET } })
    const redacted = createOdooHub({
      fetch: echoing.fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async (request) => ({ confirmed: true, argsHash: request.argsHash })
    })
    const dropped = await redacted.call({ opId: 'odoo.object.create', args, ownerWebContentsId: 41 })
    expect(dropped.ok).toBe(false)
    if (!dropped.ok) {
      expect(dropped.error.code).toBe('redacted')
      expect(JSON.stringify(dropped)).not.toContain(SECRET)
    }
  })

  it('does not call the server when confirm disagrees, throws, or the secret disappears mid-confirm', async () => {
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const fetchImpl = vi.fn(() => { throw new Error('fetch must not be called') }) as typeof fetch
    const mismatch = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async () => ({ confirmed: true, argsHash: 'nope' })
    })
    const mismatchResult = await mismatch.call({
      opId: 'odoo.object.unlink',
      args: { model: 'res.partner', ids: [3] },
      ownerWebContentsId: 41
    })
    expect(mismatchResult.ok).toBe(false)
    if (!mismatchResult.ok) expect(mismatchResult.error.code).toBe('confirm-declined')

    const thrown = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async () => { throw new Error(`card failed ${SECRET}`) }
    })
    const thrownResult = await thrown.call({
      opId: 'odoo.object.write',
      args: { model: 'res.partner', ids: [3], values: { name: 'x' } },
      ownerWebContentsId: 41
    })
    expect(thrownResult.ok).toBe(false)
    if (!thrownResult.ok) expect(JSON.stringify(thrownResult)).not.toContain(SECRET)

    const box = memoryStore(saved)
    const cleared = createOdooHub({
      fetch: fetchImpl,
      secrets: box.store,
      confirm: async (request) => {
        box.store.clear(ODOO_CONNECTION_ID)
        return { confirmed: true, argsHash: request.argsHash }
      }
    })
    const gone = await cleared.call({
      opId: 'odoo.object.write',
      args: { model: 'res.partner', ids: [3], values: { name: 'x' } },
      ownerWebContentsId: 41
    })
    expect(gone.ok).toBe(false)
    if (!gone.ok) expect(gone.error.code).toBe('not-connected')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects an unknown operation, a bad model, a missing sender, and a write with no connection', async () => {
    const fetchImpl = vi.fn(() => { throw new Error('fetch must not be called') }) as typeof fetch
    const confirm = vi.fn(async () => ({ confirmed: true, argsHash: '' }))
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const hub = createOdooHub({ fetch: fetchImpl, secrets: memoryStore(saved).store, confirm })
    expect((await hub.call({ opId: 'odoo.object.drop' })).ok).toBe(false)
    const badModel = await hub.call({
      opId: 'odoo.object.create',
      args: { model: '../x', values: { name: 'a' } },
      ownerWebContentsId: 41
    })
    expect(badModel.ok).toBe(false)
    const noSender = await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: 'a' } }
    })
    expect(noSender.ok).toBe(false)
    if (!noSender.ok) expect(noSender.error.code).toBe('invalid-input')
    expect(confirm).not.toHaveBeenCalled()

    const offline = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore().store,
      confirm
    })
    const write = await offline.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: 'a' } },
      ownerWebContentsId: 41
    })
    expect(write.ok).toBe(false)
    if (!write.ok) expect(write.error.code).toBe('not-connected')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it(
    'disconnects by clearing the stored credential and reports a failed delete without claiming it is gone',
    async () => {
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const audits: unknown[] = []
    const { store } = memoryStore(saved)
    const hub = createOdooHub({
      fetch: vi.fn() as typeof fetch,
      secrets: store,
      confirm: async () => ({ confirmed: false, argsHash: '' }),
      audit: (event, detail) => audits.push({ event, detail })
    })
    expect(await hub.disconnect()).toEqual({ ok: true, status: { connected: false } })
    expect(hub.status()).toEqual({ connected: false })
    expect(audits).toEqual([{ event: 'mcp.disconnected', detail: { connectionId: 'odoo', keyFileRemoved: true } }])

    let stuck = saved
    const stuckHub = createOdooHub({
      fetch: vi.fn() as typeof fetch,
      secrets: { get: () => stuck, set: () => undefined, clear: () => false },
      confirm: async () => ({ confirmed: false, argsHash: '' })
    })
    const failed = await stuckHub.disconnect()
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(JSON.stringify(failed)).not.toContain(SECRET)
    expect(stuckHub.status().connected).toBe(true)
    expect(failed).toEqual({
      ok: false,
      error: { code: 'secret-unclear', message: 'The stored Odoo credential could not be deleted.' }
    })
  })

  it('sends a write as ids plus values, and asks fields_get only for names and types', async () => {
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const wrote = jsonFetch({ jsonrpc: '2.0', id: 1, result: true })
    const writer = createOdooHub({
      fetch: wrote.fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async (request) => ({ confirmed: true, argsHash: request.argsHash })
    })
    const changed = await writer.call({
      opId: 'odoo.object.write',
      args: { model: 'res.partner', ids: [3], values: { name: 'Acme' } },
      ownerWebContentsId: 41
    })
    expect(changed).toEqual({ ok: true, result: true })
    expect(bodyOf(wrote.calls[0]?.init)).toMatchObject({
      params: {
        method: 'execute_kw',
        args: ['mycompany', 7, SECRET, 'res.partner', 'write', [[3], { name: 'Acme' }]]
      }
    })
    expect(bodyOf(wrote.calls[0]?.init)).not.toHaveProperty('params.args.6')

    const fields = jsonFetch({ jsonrpc: '2.0', id: 1, result: { name: { string: 'Name', type: 'char' } } })
    const reader = createOdooHub({
      fetch: fields.fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async () => ({ confirmed: false, argsHash: '' })
    })
    const listed = await reader.call({ opId: 'odoo.object.fields_get', args: { model: 'res.partner' } })
    expect(listed.ok).toBe(true)
    expect(bodyOf(fields.calls[0]?.init)).toMatchObject({
      params: {
        args: [
          'mycompany',
          7,
          SECRET,
          'res.partner',
          'fields_get',
          [],
          { attributes: ['string', 'type'] }
        ]
      }
    })
  })

  it('does not publish a login, database, or host that is the saved credential', () => {
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: SECRET,
      login: SECRET,
      credential: SECRET,
      uid: 7
    })
    const hub = createOdooHub({
      fetch: vi.fn() as typeof fetch,
      secrets: memoryStore(saved).store,
      confirm: async () => ({ confirmed: false, argsHash: '' })
    })
    const published = hub.status()
    expect(published).toEqual({
      connected: true,
      host: 'mycompany.example.com',
      database: '',
      login: '',
      uid: 7
    })
    expect(JSON.stringify(published)).not.toContain(SECRET)
  })

  it('drops a reply that echoes a credential containing a quote or a backslash', async () => {
    for (const secret of ['p"w', 'a\\b']) {
      const saved = JSON.stringify({
        v: 1,
        baseUrl: 'https://mycompany.example.com',
        database: 'mycompany',
        login: 'demo',
        credential: secret,
        uid: 7
      })
      const echo = createOdooHub({
        fetch: (async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { note: secret } }), {
            status: 200
          })) as typeof fetch,
        secrets: { get: () => saved, set: () => undefined, clear: () => true },
        confirm: async () => ({ confirmed: false, argsHash: '' })
      })
      const echoed = await echo.call({ opId: 'odoo.common.version' })
      expect(echoed.ok, JSON.stringify(secret)).toBe(false)
      if (!echoed.ok) expect(echoed.error.code).toBe('redacted')

      const raw = createOdooHub({
        fetch: (async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: secret }), {
            status: 200
          })) as typeof fetch,
        secrets: { get: () => saved, set: () => undefined, clear: () => true },
        confirm: async () => ({ confirmed: false, argsHash: '' })
      })
      const rawResult = await raw.call({ opId: 'odoo.common.version' })
      expect(rawResult.ok, JSON.stringify(secret)).toBe(false)

      const clean = createOdooHub({
        fetch: (async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { server_version: '18.0' } }), {
            status: 200
          })) as typeof fetch,
        secrets: { get: () => saved, set: () => undefined, clear: () => true },
        confirm: async () => ({ confirmed: false, argsHash: '' })
      })
      expect(await clean.call({ opId: 'odoo.common.version' })).toEqual({
        ok: true,
        result: { server_version: '18.0' }
      })
    }
  })

  it('keeps a number, boolean, or null when that word is the credential', async () => {
    const cases: { secret: string; result: unknown }[] = [
      { secret: 'false', result: false },
      { secret: 'null', result: null },
      { secret: '18', result: { server_version: 18 } }
    ]
    for (const { secret, result } of cases) {
      const saved = JSON.stringify({
        v: 1,
        baseUrl: 'https://mycompany.example.com',
        database: 'mycompany',
        login: 'demo',
        credential: secret,
        uid: 7
      })
      const hub = createOdooHub({
        fetch: (async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 })) as typeof fetch,
        secrets: { get: () => saved, set: () => undefined, clear: () => true },
        confirm: async () => ({ confirmed: false, argsHash: '' })
      })
      const reply = await hub.call({ opId: 'odoo.common.version' })
      expect(reply.ok, JSON.stringify({ secret, result })).toBe(true)
      if (reply.ok) expect(reply.result).toEqual(result)

      const echoed = createOdooHub({
        fetch: (async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: secret }), { status: 200 })) as typeof fetch,
        secrets: { get: () => saved, set: () => undefined, clear: () => true },
        confirm: async () => ({ confirmed: false, argsHash: '' })
      })
      const leaked = await echoed.call({ opId: 'odoo.common.version' })
      expect(leaked.ok, JSON.stringify(secret)).toBe(false)
    }
  })

  it('drops a credential hidden in a nested value or an object key', async () => {
    const cases: { secret: string; result: unknown }[] = [
      { secret: 'p"w', result: { rows: [{ note: 'p"w' }] } },
      { secret: 'p"w', result: { 'p"w': 1 } },
      { secret: 'a\\b', result: ['a\\b'] }
    ]
    for (const { secret, result } of cases) {
      const saved = JSON.stringify({
        v: 1,
        baseUrl: 'https://mycompany.example.com',
        database: 'mycompany',
        login: 'demo',
        credential: secret,
        uid: 7
      })
      const hub = createOdooHub({
        fetch: (async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 })) as typeof fetch,
        secrets: { get: () => saved, set: () => undefined, clear: () => true },
        confirm: async () => ({ confirmed: false, argsHash: '' })
      })
      const echoed = await hub.call({ opId: 'odoo.common.version' })
      expect(echoed.ok, JSON.stringify(secret)).toBe(false)
      if (!echoed.ok) {
        expect(echoed.error.code).toBe('redacted')
        expect(JSON.stringify(echoed)).not.toContain(secret)
      }
    }
  })

  it('shows unlink ids on the confirm card and sends nothing when the user declines', async () => {
    const fetchImpl = vi.fn(() => {
      throw new Error('fetch must not be called')
    }) as typeof fetch
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const seen: OdooConfirmRequest[] = []
    const hub = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async (request) => {
        seen.push(request)
        return { confirmed: false, argsHash: request.argsHash }
      }
    })
    const declined = await hub.call({
      opId: 'odoo.object.unlink',
      args: { model: 'res.partner', ids: [3, 9] },
      ownerWebContentsId: 41
    })
    expect(declined.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen[0]?.details).toContainEqual({ label: 'Ids', value: '3, 9' })
    expect(JSON.stringify(seen)).not.toContain(SECRET)
  })

  it('shows write ids and scalar values, and redacts a value that contains the credential', async () => {
    const fetchImpl = vi.fn(() => {
      throw new Error('fetch must not be called')
    }) as typeof fetch
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: SECRET,
      uid: 7
    })
    const seen: OdooConfirmRequest[] = []
    const hub = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(saved).store,
      confirm: async (request) => {
        seen.push(request)
        return { confirmed: false, argsHash: '' }
      }
    })
    const declined = await hub.call({
      opId: 'odoo.object.write',
      args: {
        model: 'res.partner',
        ids: [3, 9],
        values: { name: null, active: false, count: 0, note: `x${SECRET}y` }
      },
      ownerWebContentsId: 41
    })
    expect(declined.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen[0]?.details).toEqual([
      { label: 'Operation', value: 'Change an Odoo record' },
      { label: 'Model', value: 'res.partner' },
      { label: 'Ids', value: '3, 9' },
      { label: 'Values', value: 'name=null, active=false, count=0, note=[redacted]' }
    ])
    expect(JSON.stringify(seen)).not.toContain(SECRET)
  })

  it('hides a model or an id list that contains the credential', async () => {
    const fetchImpl = vi.fn(() => {
      throw new Error('fetch must not be called')
    }) as typeof fetch
    const seen: OdooConfirmRequest[] = []
    const partner = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(
        JSON.stringify({
          v: 1,
          baseUrl: 'https://mycompany.example.com',
          database: 'mycompany',
          login: 'demo',
          credential: 'partner',
          uid: 7
        })
      ).store,
      confirm: async (request) => {
        seen.push(request)
        return { confirmed: false, argsHash: '' }
      }
    })
    const hiddenModel = await partner.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: 'Acme' } },
      ownerWebContentsId: 41
    })
    expect(hiddenModel.ok).toBe(false)
    expect(seen[0]?.details.find((row) => row.label === 'Model')?.value).toBe('[redacted]')
    expect(JSON.stringify(seen[0]?.details)).not.toContain('partner')

    const idSeen: OdooConfirmRequest[] = []
    const digits = createOdooHub({
      fetch: fetchImpl,
      secrets: memoryStore(
        JSON.stringify({
          v: 1,
          baseUrl: 'https://mycompany.example.com',
          database: 'mycompany',
          login: 'demo',
          credential: '3',
          uid: 7
        })
      ).store,
      confirm: async (request) => {
        idSeen.push(request)
        return { confirmed: false, argsHash: '' }
      }
    })
    const hiddenIds = await digits.call({
      opId: 'odoo.object.unlink',
      args: { model: 'res.partner', ids: [3, 9] },
      ownerWebContentsId: 41
    })
    expect(hiddenIds.ok).toBe(false)
    expect(idSeen[0]?.details).toContainEqual({ label: 'Ids', value: '[redacted]' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
