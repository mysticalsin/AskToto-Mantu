import { describe, expect, it, vi } from 'vitest'
import { ConnectorConfirmStateSchema } from '@shared/connector-confirm'
import { createOdooHub } from './odoo-hub'

const SAVED = JSON.stringify({
  v: 1,
  baseUrl: 'https://mycompany.example.com',
  database: 'mycompany',
  login: 'demo',
  credential: 'super-secret-odoo-key',
  uid: 7
})

function confirmHub(seen: { label: string; value: string }[][]) {
  const fetchImpl = vi.fn(async () => {
    throw new Error('fetch must not run')
  })
  const hub = createOdooHub({
    fetch: fetchImpl as typeof fetch,
    secrets: { get: () => SAVED, set: () => undefined, clear: () => true },
    confirm: async (request) => {
      seen.push(request.details)
      return { confirmed: false, argsHash: request.argsHash }
    }
  })
  return { hub, fetchImpl }
}

function card(details: { label: string; value: string }[] | undefined) {
  return {
    proposalId: 'a'.repeat(32),
    nonce: 'b'.repeat(64),
    argsHash: 'c'.repeat(64),
    summary: 'Create an Odoo record',
    connectorLabel: 'Odoo',
    effectClass: 'irreversible_write' as const,
    details,
    expiresAt: 1
  }
}

describe('Odoo write confirm card', () => {
  it('shows a 2000-character note on a card the confirm window accepts', async () => {
    const note = 'n'.repeat(2000)
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: 'super-secret-odoo-key',
      uid: 7
    })
    const seen: { label: string; value: string }[][] = []
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch must not run')
    })
    const hub = createOdooHub({
      fetch: fetchImpl as typeof fetch,
      secrets: { get: () => saved, set: () => undefined, clear: () => true },
      confirm: async (request) => {
        seen.push(request.details)
        return { confirmed: false, argsHash: request.argsHash }
      }
    })
    const result = await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { note } },
      ownerWebContentsId: 41
    })
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen).toHaveLength(1)
    expect(seen[0]?.every((row) => row.value.length <= 2000 && row.label.length <= 120)).toBe(true)
    expect(seen[0]?.length).toBeLessThanOrEqual(80)
    expect(seen[0]?.some((row) => row.value === note)).toBe(true)
    const shown = {
      proposalId: 'a'.repeat(32),
      nonce: 'b'.repeat(64),
      argsHash: 'c'.repeat(64),
      summary: 'Create an Odoo record',
      connectorLabel: 'Odoo',
      effectClass: 'irreversible_write' as const,
      details: seen[0],
      expiresAt: 1
    }
    expect(ConnectorConfirmStateSchema.safeParse(shown).success).toBe(true)
  })

  it('escapes a bidi override in the confirm values', async () => {
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: 'super-secret-odoo-key',
      uid: 7
    })
    const seen: { label: string; value: string }[][] = []
    const hub = createOdooHub({
      fetch: (async () => {
        throw new Error('fetch must not run')
      }) as typeof fetch,
      secrets: { get: () => saved, set: () => undefined, clear: () => true },
      confirm: async (request) => {
        seen.push(request.details)
        return { confirmed: false, argsHash: request.argsHash }
      }
    })
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: 'Acme\u202Eterces' } },
      ownerWebContentsId: 41
    })
    const values = seen[0]?.find((row) => row.label === 'Values')
    expect(values?.value).toBe('name=Acme\\u{202E}terces')
    expect(seen[0]?.some((row) => row.value.includes('\u202E'))).toBe(false)
  })

  it('shows 79 short create fields on one values row the confirm window accepts', async () => {
    const values = Object.fromEntries(Array.from({ length: 79 }, (_, index) => [`f${index}`, 'x']))
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    const result = await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values },
      ownerWebContentsId: 41
    })
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen).toHaveLength(1)
    expect(seen[0]?.map((row) => row.label)).toEqual(['Operation', 'Model', 'Values'])
    expect(seen[0]?.find((row) => row.label === 'Values')?.value.length).toBeLessThanOrEqual(2000)
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('splits a values line that is longer than the card allows into one row per field', async () => {
    const name = 'A'.repeat(1000)
    const note = 'B'.repeat(1000)
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    const result = await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name, note } },
      ownerWebContentsId: 41
    })
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen[0]?.find((row) => row.label === 'Values')).toBeUndefined()
    expect(seen[0]?.find((row) => row.label === 'name')?.value).toBe(name)
    expect(seen[0]?.find((row) => row.label === 'note')?.value).toBe(note)
    expect(seen[0]?.map((row) => row.label)).toEqual(['Operation', 'Model', 'name', 'note'])
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('keeps ids when a long write is split into one row per field', async () => {
    const name = 'A'.repeat(1000)
    const note = 'B'.repeat(1000)
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.write',
      args: { model: 'res.partner', ids: [3, 4], values: { name, note } },
      ownerWebContentsId: 41
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen[0]?.map((row) => row.label)).toEqual(['Operation', 'Model', 'Ids', 'name', 'note'])
    expect(seen[0]?.find((row) => row.label === 'Ids')?.value).toBe('3, 4')
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('escapes controls, bidi marks and the byte order mark in one values row', async () => {
    const raw = 'A\u0000\u007f\u009f\u200b\u200f\u2028\u202e\u2060\u2069\ufeffZ'
    const seen: { label: string; value: string }[][] = []
    const { hub } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: raw } },
      ownerWebContentsId: 41
    })
    const values = seen[0]?.find((row) => row.label === 'Values')
    expect(values?.value).toBe(
      'name=A\\u{0000}\\u{007F}\\u{009F}\\u{200B}\\u{200F}\\u{2028}\\u{202E}\\u{2060}\\u{2069}\\u{FEFF}Z'
    )
    expect(seen[0]?.some((row) => row.value.includes('\u202E') || row.value.includes('\n'))).toBe(false)
  })

  it('escapes a Windows carriage return in the confirm values', async () => {
    const seen: { label: string; value: string }[][] = []
    const { hub } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: 'Acme\rPrivate' } },
      ownerWebContentsId: 41
    })
    expect(seen[0]?.find((row) => row.label === 'Values')?.value).toBe('name=Acme\\u{000D}Private')
    expect(seen[0]?.some((row) => row.value.includes('\r'))).toBe(false)
  })

  it('redacts the credential before it escapes the other field', async () => {
    const seen: { label: string; value: string }[][] = []
    const { hub } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: {
        model: 'res.partner',
        values: { name: 'Acme\u202E', note: 'super-secret-odoo-key' }
      },
      ownerWebContentsId: 41
    })
    expect(seen[0]?.find((row) => row.label === 'Values')?.value).toBe('name=Acme\\u{202E}, note=[redacted]')
    expect(JSON.stringify(seen)).not.toContain('super-secret-odoo-key')
  })

  it('refuses before confirm when escaping makes one value longer than the card allows', async () => {
    const note = '\n'.repeat(251)
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    const result = await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { note } },
      ownerWebContentsId: 41
    })
    expect(result).toEqual({
      ok: false,
      error: { code: 'invalid-input', message: 'That Odoo call could not be read.' }
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen).toHaveLength(0)
  })

  it('redacts a credential that the escape text would otherwise spell', async () => {
    const saved = JSON.stringify({
      v: 1,
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: '000A',
      uid: 7
    })
    const seen: { label: string; value: string }[][] = []
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch must not run')
    })
    const hub = createOdooHub({
      fetch: fetchImpl as typeof fetch,
      secrets: { get: () => saved, set: () => undefined, clear: () => true },
      confirm: async (request) => {
        seen.push(request.details)
        return { confirmed: false, argsHash: request.argsHash }
      }
    })
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { name: 'Acme\n' } },
      ownerWebContentsId: 41
    })
    expect(seen[0]?.find((row) => row.label === 'Values')?.value).toBe('name=[redacted]')
    expect(JSON.stringify(seen)).not.toContain('000A')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps one values row when the escaped line is exactly 2000 characters', async () => {
    const note = 'n'.repeat(1995)
    const seen: { label: string; value: string }[][] = []
    const { hub } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { note } },
      ownerWebContentsId: 41
    })
    const values = seen[0]?.find((row) => row.label === 'Values')
    expect(values?.value).toBe(`note=${note}`)
    expect(values?.value.length).toBe(2000)
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('splits when the escaped values line is 2001 characters', async () => {
    const note = 'n'.repeat(1996)
    const seen: { label: string; value: string }[][] = []
    const { hub } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values: { note } },
      ownerWebContentsId: 41
    })
    expect(seen[0]?.find((row) => row.label === 'Values')).toBeUndefined()
    expect(seen[0]?.find((row) => row.label === 'note')?.value).toBe(note)
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('still confirms 78 short fields on one values row', async () => {
    const values = Object.fromEntries(Array.from({ length: 78 }, (_, index) => [`f${index}`, 'x']))
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values },
      ownerWebContentsId: 41
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen).toHaveLength(1)
    expect(seen[0]?.find((row) => row.label === 'Values')?.value.length).toBeLessThanOrEqual(2000)
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('splits 78 long fields into 80 rows the confirm window accepts', async () => {
    const values = Object.fromEntries(Array.from({ length: 78 }, (_, index) => [`f${index}`, 'x'.repeat(40)]))
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values },
      ownerWebContentsId: 41
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen[0]?.length).toBe(80)
    expect(seen[0]?.find((row) => row.label === 'Values')).toBeUndefined()
    expect(seen[0]?.every((row) => row.value.length <= 2000 && row.label.length <= 120)).toBe(true)
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('shows 78 short fields and the ids on one values row', async () => {
    const values = Object.fromEntries(Array.from({ length: 78 }, (_, index) => [`f${index}`, 'x']))
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    const result = await hub.call({
      opId: 'odoo.object.write',
      args: { model: 'res.partner', ids: [3], values },
      ownerWebContentsId: 41
    })
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen).toHaveLength(1)
    expect(seen[0]?.map((row) => row.label)).toEqual(['Operation', 'Model', 'Ids', 'Values'])
    expect(seen[0]?.find((row) => row.label === 'Ids')?.value).toBe('3')
    expect(seen[0]?.find((row) => row.label === 'Values')?.value.length).toBeLessThanOrEqual(2000)
    expect(ConnectorConfirmStateSchema.safeParse(card(seen[0])).success).toBe(true)
  })

  it('refuses 79 long fields before confirm when the split card would exceed 80 rows', async () => {
    const values = Object.fromEntries(Array.from({ length: 79 }, (_, index) => [`f${index}`, 'x'.repeat(40)]))
    const seen: { label: string; value: string }[][] = []
    const { hub, fetchImpl } = confirmHub(seen)
    const result = await hub.call({
      opId: 'odoo.object.create',
      args: { model: 'res.partner', values },
      ownerWebContentsId: 41
    })
    expect(result).toEqual({
      ok: false,
      error: { code: 'invalid-input', message: 'That Odoo call could not be read.' }
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(seen).toHaveLength(0)
  })
})
