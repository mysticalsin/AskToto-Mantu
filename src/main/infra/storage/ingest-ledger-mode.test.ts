import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import type { IngestLedgerMode } from './ingest-ledger'

const audit = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: { isPackaged: true }, safeStorage: {} }))
vi.mock('../../logger', () => ({ auditLog: audit, mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

let ledger: typeof import('./ingest-ledger')
function settings(mode?: unknown): Settings {
  return { ingestLedgerMode: mode, meetingsFolder: '/synthetic/private/meetings' } as Settings
}

beforeEach(async () => {
  audit.mockReset()
  vi.resetModules()
  ledger = await import('./ingest-ledger')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('shipped profile ledger mode', () => {
  it.each<IngestLedgerMode>(['legacy', 'expand', 'switch'])('selects the exact profile mode %s', (mode) => {
    expect(ledger.ingestLedgerMode(settings(mode))).toBe(mode)
  })

  it.each([undefined, null, '', 'off', '1', 'true', 'SWITCH', ' switch ', 'unknown', 1])(
    'falls back to legacy for an absent or invalid raw profile value %s', (mode) => {
      expect(ledger.ingestLedgerMode(settings(mode))).toBe('legacy')
    }
  )

  it.each(['ASKTOTO_LEDGER_USERDATA', 'METIS_LEDGER_USERDATA', 'ASKTOTO_FEATURE_LEDGER_USERDATA'])(
    'ignores the old %s environment selector on packaged bytes', (name) => {
      expect(app.isPackaged).toBe(true)
      vi.stubEnv(name, 'switch')
      expect(ledger.ingestLedgerMode(settings())).toBe('legacy')
      expect(ledger.ingestLedgerMode(settings('expand'))).toBe('expand')
      vi.stubEnv(name, 'legacy')
      expect(ledger.ingestLedgerMode(settings('switch'))).toBe('switch')
    }
  )

  it('uses each caller profile instead of retaining the previous profile mode', () => {
    expect(ledger.ingestLedgerMode(settings('switch'))).toBe('switch')
    expect(ledger.ingestLedgerMode(settings('legacy'))).toBe('legacy')
    expect(ledger.ingestLedgerMode(settings('expand'))).toBe('expand')
  })
})

describe('one content-free active-mode audit per launch', () => {
  it.each<IngestLedgerMode>(['legacy', 'expand', 'switch'])('emits only the active %s mode once', (mode) => {
    ledger.auditIngestLedgerModeOnce(settings(mode))
    ledger.auditIngestLedgerModeOnce(settings(mode))
    ledger.auditIngestLedgerModeOnce(settings('legacy'))
    expect(audit.mock.calls).toEqual([['brain.ingest_ledger.mode', { mode }]])
    expect(JSON.stringify(audit.mock.calls)).not.toContain('/synthetic/private/meetings')
  })

  it('audits legacy for a profile that predates the setting', () => {
    ledger.auditIngestLedgerModeOnce(settings())
    expect(audit.mock.calls).toEqual([['brain.ingest_ledger.mode', { mode: 'legacy' }]])
  })

  it('does not consume the launch guard when audit initialization throws before emitting', () => {
    audit.mockImplementationOnce(() => { throw new Error('synthetic initialization failure') })
    expect(() => ledger.auditIngestLedgerModeOnce(settings('legacy'))).toThrow('synthetic initialization failure')
    ledger.auditIngestLedgerModeOnce(settings('switch'))
    ledger.auditIngestLedgerModeOnce(settings('expand'))
    expect(audit).toHaveBeenCalledTimes(2)
    expect(audit).toHaveBeenLastCalledWith('brain.ingest_ledger.mode', { mode: 'switch' })
  })

  it('initializes the audit from effective settings after profile override and logging setup', () => {
    const source = readFileSync(join(__dirname, '../../index.ts'), 'utf8').replace(/\r\n/g, '\n')
    const ready = source.indexOf('app.whenReady().then(async () => {')
    const override = source.indexOf("if (process.env.ASKTOTO_USERDATA) app.setPath('userData', process.env.ASKTOTO_USERDATA)")
    expect(override).toBeGreaterThan(-1)
    expect(ready).toBeGreaterThan(override)
    expect(source.match(/auditIngestLedgerModeOnce\(getSettings\(\)\)/g)).toHaveLength(1)
    expect(source.slice(ready)).toMatch(/^app\.whenReady\(\)\.then\(async \(\) => \{\s+initLogging\(\)[^\n]*\n\s*(?:\/\/[^\n]*\n\s*)*auditIngestLedgerModeOnce\(getSettings\(\)\)/)
  })
})
