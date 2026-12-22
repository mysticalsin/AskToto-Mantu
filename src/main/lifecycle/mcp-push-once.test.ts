/**
 * A push needs the person's OK each time, so nothing is kept to send later: a cancelled push never leaves, a failed
 * one is reported as not sent, and nothing is written to disk.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const write = vi.fn()
const crm = vi.fn(async (..._args: unknown[]) => undefined)
vi.mock('electron')
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, auditLog: vi.fn() }))
vi.mock('../features/connectors/mcp-call-runtime', () => ({
  mcpCallRuntime: () => ({ write }),
  mcpTargetFor: (c: unknown) => c
}))
vi.mock('../features/connectors/mcp-refresh-transport', () => ({ createMcpPushTransport: () => vi.fn() }))
vi.mock('../mcp/mcpSecrets', () => ({ hasMcpApiKey: () => true }))
vi.mock('../operator-ingest', () => ({ recordOperatorCrmSend: (...a: unknown[]) => crm(...a) }))
vi.mock('../recall', () => ({ isMeetingConfidentialOnDisk: async () => false }))
vi.mock('../time-saved-log', () => ({ appendTimeSavedEvent: vi.fn(), estimateMcpPushMinutes: () => 1 }))

import * as runtime from './mcp-push-queue-runtime'

type Result = { ok: boolean; error?: string; refusal?: string }
const api = runtime as unknown as {
  runMcpPush(input: Record<string, unknown>): Promise<Result>
  createOperatorCrmRetry(getSettings: () => unknown): (ids: string[]) => Promise<void>
  removeLegacyPushQueue(userData: string): void
}

const push = () =>
  api.runMcpPush({
    conn: { id: 'bidstack', kind: 'bidstack', label: 'Northwind CRM' },
    connectionId: 'bidstack',
    toolName: 'create_note',
    args: { title: 'Northwind follow up' },
    ownerWebContentsId: 7,
    recheck: async () => null,
    getSettings: () => ({})
  })

describe('mcp push is sent once or reported', () => {
  beforeEach(() => {
    write.mockReset()
    crm.mockClear()
  })

  it('a cancelled push keeps its own wording and is asked for once', async () => {
    write.mockResolvedValue({ ok: false, error: 'Cancelled. Nothing was changed.', refusal: 'confirm_declined' })
    const r = await push()
    expect(r.error).toBe('Cancelled. Nothing was changed.')
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('a push that fails on the way says it was not sent', async () => {
    write.mockResolvedValue({ ok: false, error: 'Could not reach Northwind CRM.' })
    expect((await push()).error).toBe('Not sent. Could not reach Northwind CRM.')
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('a timeout does not claim the push was not sent', async () => {
    write.mockResolvedValue({ ok: false, error: 'Timed out connecting to Northwind CRM.' })
    expect((await push()).error).toMatch(/^Not confirmed as sent\./)
  })

  it('the same push cannot be in flight twice', async () => {
    let release = (_: unknown) => {}
    write.mockReturnValue(new Promise((resolve) => (release = resolve)))
    const first = push()
    await expect(push()).resolves.toEqual({ ok: false, error: 'This push is already being sent.' })
    release({ ok: true })
    await first
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('an operator retry is answered as failed, not sent', async () => {
    await api.createOperatorCrmRetry(() => ({}))(['abc', 'abc'])
    expect(crm).toHaveBeenCalledTimes(1)
    expect(crm.mock.calls[0]?.[1]).toMatchObject({ id: 'abc', status: 'failed' })
    expect(write).not.toHaveBeenCalled()
  })

  it('removes the queue file an older version left, with its text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-queue-'))
    const file = join(dir, 'mcp-push-queue.json')
    writeFileSync(file, '{"actions":[{"payload":{"title":"Northwind"}}]}')
    writeFileSync(`${file}.tmp`, '{}')
    api.removeLegacyPushQueue(dir)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(() => api.removeLegacyPushQueue(dir)).not.toThrow()
    rmSync(dir, { recursive: true, force: true })
  })
})
