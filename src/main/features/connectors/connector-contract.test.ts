import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONNECTOR_CATALOG, isWriteEffect } from '@shared/connector-catalog'
import { allowedClassesFor } from '@shared/connector-effects'
import { OUTLOOK_DRAFT_SCOPES, OUTLOOK_EVENT_SCOPES } from '../../outlook-write'
import { createBuiltinHandlers } from './connector-handlers'
import { OUTLOOK_CONSENT_COPY } from './connector-runtime'

const MAIN = join(__dirname, '..', '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : []
  })
}

describe('connector catalog <-> handler contract', () => {
  const handlers = createBuiltinHandlers()

  it('has a handler for every catalog op and a catalog entry for every handler (no advertised fake)', () => {
    expect(Object.keys(handlers).sort()).toEqual(CONNECTOR_CATALOG.map((op) => op.opId).sort())
  })

  it('declares the same scopes the Graph code actually requests', () => {
    const byId = (id: string) => CONNECTOR_CATALOG.find((op) => op.opId === id)?.scopes
    expect(byId('outlook.draft.create')).toEqual(OUTLOOK_DRAFT_SCOPES)
    expect(byId('outlook.event.create')).toEqual(OUTLOOK_EVENT_SCOPES)
  })

  it('carries consent copy for every write op so a stale grant keeps the existing honest message', () => {
    for (const op of CONNECTOR_CATALOG.filter((o) => o.kind === 'outlook' && isWriteEffect(o.effect))) {
      expect(OUTLOOK_CONSENT_COPY[op.opId]).toMatch(/will not send/i)
    }
  })

  it('has no Graph consent copy for Apple Calendar, whose permission is an OS permission', () => {
    expect(OUTLOOK_CONSENT_COPY['apple.calendar.event.create']).toBeUndefined()
  })

  it('declares an apple_calendar write op that the handler map really serves', () => {
    const op = CONNECTOR_CATALOG.find((o) => o.kind === 'apple_calendar')
    expect(op && isWriteEffect(op.effect)).toBe(true)
    expect(Object.keys(handlers)).toContain('apple.calendar.event.create')
  })
})

describe('write paths cannot bypass the ActionGuard', () => {
  // Direct Graph write calls are legal only inside the catalog handlers, which the executor gates.
  const GRAPH_WRITE_CALLERS = new Set(['features/connectors/connector-handlers', 'outlook-write'])
  // The only raw MCP push call sites (G64): the client itself and the runtime that classifies, confirms and approves.
  const LEGACY_MCP_PUSH_CALLERS = new Set(['mcp/mcpClient', 'features/connectors/mcp-call-runtime'])

  const files = sources(MAIN).map((f) => ({
    rel: relative(MAIN, f)
      .replaceAll('\\', '/')
      .replace(/\.tsx?$/, ''),
    text: readFileSync(f, 'utf8')
  }))

  it('only the catalog handlers call the Outlook write functions', () => {
    const callers = files
      .filter((f) => /\bcreateOutlook(?:Draft|Event)\s*\(/.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => !GRAPH_WRITE_CALLERS.has(rel))
    expect(callers).toEqual([])
  })

  it('LEGACY_MCP_PUSH_CALLERS is exactly mcpClient + mcp-call-runtime', () => {
    const callers = files.filter((f) => /\bpushToMcp\s*\(/.test(f.text)).map((f) => f.rel)
    expect(callers.sort()).toEqual([...LEGACY_MCP_PUSH_CALLERS].sort())
  })

  it('does not mint an approval locally: the confirm card is the only source of a proposal id', () => {
    const runtime = files.find((f) => f.rel === 'features/connectors/connector-runtime')?.text ?? ''
    expect(runtime).not.toMatch(/randomBytes/)
    expect(runtime).toMatch(/approval: outcome\.approval/)
  })

  it('G97 (S-08): only the confirm broker mints into the approval ledger the write gate spends', () => {
    const minters = files
      // Files that reach the approval ledger at all (an unrelated `ledger.mint` elsewhere is not this ledger).
      .filter((f) => /from '\.{1,2}\/[\w/.-]*approval-ledger'/.test(f.text))
      .filter((f) => /\bconnectorApprovalLedger\(\)\.mint\(|\bledger\.mint\(/.test(f.text))
      .map((f) => f.rel)
    expect(minters).toEqual(['features/connectors/connector-confirm-broker'])
  })

  it('every catalog op declares an effectClass allowed for its effect', () => {
    for (const op of CONNECTOR_CATALOG) expect(allowedClassesFor(op.effect)).toContain(op.effectClass)
  })

  it('wires the Outlook IPC writes through the connector runtime, not the raw functions', () => {
    const index = files.find((f) => f.rel === 'index')?.text ?? ''
    const connectorsTimeIpc = files.find((f) => f.rel === 'ipc/connectors-time-ipc')?.text ?? ''
    expect(index).not.toMatch(/\bcreateOutlook(?:Draft|Event)\s*\(/)
    expect(connectorsTimeIpc).not.toMatch(/\bcreateOutlook(?:Draft|Event)\s*\(/)
    expect(index).toMatch(/registerConnectorsTimeIpc\([\s\S]{0,600}?\brunConnectorWrite\b/)
    expect(connectorsTimeIpc).toMatch(/runConnectorWrite\(\s*'outlook\.draft\.create'/)
    expect(connectorsTimeIpc).toMatch(/runConnectorWrite\(\s*'outlook\.event\.create'/)
  })
})
