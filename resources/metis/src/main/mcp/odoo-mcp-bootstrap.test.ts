import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_CATALOG_REVISION } from '@shared/connector-catalog'
import { ConnectorConfirmStateSchema, type ConnectorConfirmCard } from '@shared/connector-confirm'
import { ODOO_CATALOG_REVISION, ODOO_MCP_IPC } from '@shared/odoo-mcp'
import { createApprovalLedger } from '../features/connectors/approval-ledger'
import { createConnectorConfirmBroker } from '../features/connectors/connector-confirm-broker'
import { writeArgsHash } from '../features/connectors/connector-executor'
import { bootstrapOdooMcp, odooConfirmFromBroker } from './odoo-mcp-bootstrap'

describe('bootstrapOdooMcp', () => {
  it('registers the hub on the MCP IPC channels and stores a credential only through the given store', async () => {
    const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>()
    const secrets = {
      get: vi.fn(() => null),
      set: vi.fn(),
      clear: vi.fn(() => true)
    }
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 7 }), { status: 200 })
    )
    bootstrapOdooMcp({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      secrets,
      confirm: async () => ({ confirmed: false, argsHash: '' }),
      fetch: fetchImpl as typeof fetch
    })
    expect([...handlers.keys()].sort()).toEqual(Object.values(ODOO_MCP_IPC).sort())
    const listed = await handlers.get(ODOO_MCP_IPC.catalog)!({}, undefined)
    expect(listed).toMatchObject({ ok: true, catalog: { id: 'odoo', adminListed: true, userConnectable: true } })
    await handlers.get(ODOO_MCP_IPC.connect)!({}, {
      baseUrl: 'https://mycompany.example.com',
      database: 'mycompany',
      login: 'demo',
      credential: 'super-secret-odoo-key'
    })
    expect(secrets.set).toHaveBeenCalledWith('odoo', expect.stringContaining('super-secret-odoo-key'))
    expect(fetchImpl).toHaveBeenCalled()
  })

  it('confirms a write on the shared card using the live connector catalog revision', async () => {
    const secret = 'super-secret-odoo-key'
    const sent: unknown[] = []
    let clock = 1_000
    const ledger = createApprovalLedger({ now: () => clock })
    const broker = createConnectorConfirmBroker({
      send: (_id, state) => sent.push(state),
      catalogRevision: () => CONNECTOR_CATALOG_REVISION,
      now: () => clock,
      minDecideDelayMs: 0,
      schedule: () => () => undefined,
      ledger
    })
    const confirm = odooConfirmFromBroker(broker, () => CONNECTOR_CATALOG_REVISION, ledger)
    const argsHash = writeArgsHash('odoo.object.create', ODOO_CATALOG_REVISION, {
      model: 'res.partner',
      values: { name: secret }
    })
    const pending = confirm({
      ownerWebContentsId: 41,
      opId: 'odoo.object.create',
      argsHash,
      summary: 'Create an Odoo record',
      details: [
        { label: 'Operation', value: 'Create an Odoo record' },
        { label: 'Model', value: 'res.partner' }
      ]
    })
    const card = sent.find(
      (state) => (state as { proposalId: string | null }).proposalId !== null
    ) as ConnectorConfirmCard
    expect(ConnectorConfirmStateSchema.safeParse(card).success).toBe(true)
    expect(JSON.stringify(card)).not.toContain(secret)
    expect(card.connectorLabel).toBe('Odoo')
    expect(card.effectClass).toBe('irreversible_write')
    clock += 1
    expect(
      broker.decide({
        proposalId: card.proposalId,
        nonce: card.nonce,
        argsHash: card.argsHash,
        confirm: true,
        webContentsId: 41
      })
    ).toEqual({ ok: true })
    await expect(pending).resolves.toEqual({ confirmed: true, argsHash })
  })

  it('spends the approval the confirm broker minted', async () => {
    const sent: unknown[] = []
    let clock = 1_000
    const minted: { proposalId: string; argsHash: string }[] = []
    const inner = createApprovalLedger({ now: () => clock })
    const ledger = {
      mint(approval: { proposalId: string; argsHash: string }) {
        minted.push(approval)
        inner.mint(approval)
      },
      consume(approval: { proposalId: string; argsHash: string }) {
        return inner.consume(approval)
      }
    }
    const broker = createConnectorConfirmBroker({
      send: (_id, state) => sent.push(state),
      catalogRevision: () => CONNECTOR_CATALOG_REVISION,
      now: () => clock,
      minDecideDelayMs: 0,
      schedule: () => () => undefined,
      ledger
    })
    const argsHash = writeArgsHash('odoo.object.unlink', ODOO_CATALOG_REVISION, {
      model: 'res.partner',
      ids: [3, 9]
    })
    const confirm = odooConfirmFromBroker(broker, () => CONNECTOR_CATALOG_REVISION, ledger)
    const pending = confirm({
      ownerWebContentsId: 41,
      opId: 'odoo.object.unlink',
      argsHash,
      summary: 'Delete Odoo records',
      details: [{ label: 'Ids', value: '3, 9' }]
    })
    const card = sent.find((state) => (state as { proposalId: string | null }).proposalId !== null) as {
      proposalId: string
      nonce: string
      argsHash: string
    }
    clock += 1
    expect(
      broker.decide({
        proposalId: card.proposalId,
        nonce: card.nonce,
        argsHash: card.argsHash,
        confirm: true,
        webContentsId: 41
      })
    ).toEqual({ ok: true })
    await expect(pending).resolves.toEqual({ confirmed: true, argsHash })
    expect(minted).toHaveLength(1)
    expect(ledger.consume(minted[0]!)).toBe(false)
  })

  it('does not grant a write when the minted approval cannot be spent', async () => {
    const argsHash = 'b'.repeat(64)
    const confirm = odooConfirmFromBroker(
      {
        issue: async () => ({
          confirmed: true as const,
          approval: { proposalId: 'a'.repeat(32), argsHash }
        })
      },
      () => CONNECTOR_CATALOG_REVISION,
      { consume: () => false }
    )
    await expect(
      confirm({
        ownerWebContentsId: 41,
        opId: 'odoo.object.create',
        argsHash,
        summary: 'Create an Odoo record',
        details: []
      })
    ).resolves.toEqual({ confirmed: false, argsHash })
  })

  it('does not grant a write when the approval hash is not the write hash', async () => {
    const argsHash = 'b'.repeat(64)
    const confirm = odooConfirmFromBroker(
      {
        issue: async () => ({
          confirmed: true as const,
          approval: { proposalId: 'a'.repeat(32), argsHash: 'c'.repeat(64) }
        })
      },
      () => CONNECTOR_CATALOG_REVISION,
      { consume: () => true }
    )
    await expect(
      confirm({
        ownerWebContentsId: 41,
        opId: 'odoo.object.create',
        argsHash,
        summary: 'Create an Odoo record',
        details: []
      })
    ).resolves.toEqual({ confirmed: false, argsHash })
  })
})
