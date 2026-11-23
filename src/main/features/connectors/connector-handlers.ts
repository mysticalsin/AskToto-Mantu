import { calendarTodayForConnector } from '../../calendar'
import { createOutlookDraftForConnector, createOutlookEventForConnector } from '../../outlook-write'
import { createEventKitHost, type EventKitHost } from '../../infra/process/eventkit-helper-host'
import { macHelperPath, macHelperPresent } from '../../mac-helper'
import { createAppleEventCreateHandler } from './apple-calendar-handler'
import type { ConnectorHandler, ConnectorHandlers, HandlerOutcome } from './connector-executor'

export interface BuiltinHandlerDeps {
  /** Test seam; production talks to the bundled mac helper and is unavailable off macOS. */
  eventKit?: EventKitHost
  /** Test seam for Odoo JSON-RPC. Production uses the global fetch. */
  fetch?: typeof globalThis.fetch
}

function odooSessionUid(parsed: unknown): number | undefined {
  if (!parsed || typeof parsed !== 'object') return undefined
  const record = parsed as Record<string, unknown>
  const result = record.result
  const candidate = result && typeof result === 'object' ? (result as Record<string, unknown>).uid : record.uid
  return typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 0 ? candidate : undefined
}

/** The one production EventKit host: the handler and the Apple Calendar IPC both talk to the bundled mac helper through it. */
export const productionEventKit = (): EventKitHost =>
  createEventKitHost({
    platform: process.platform,
    helperPath: () => (macHelperPresent() ? macHelperPath() : null)
  })

/**
 * The only place the Graph write functions are called (a contract test pins it). Every entry here is a catalog op and
 * every catalog op is here, so nothing is advertised without a real handler.
 */
export function createBuiltinHandlers(deps: BuiltinHandlerDeps = {}): ConnectorHandlers {
  const draft: ConnectorHandler = async (input: { subject: string; body: string }): Promise<HandlerOutcome> => {
    const r = await createOutlookDraftForConnector(input)
    return r.ok && r.id
      ? { ok: true, output: { id: r.id } }
      : {
          ok: false,
          ...(r.error ? { error: r.error } : {}),
          ...(r.needsConsent ? { needsConsent: true } : {}),
          ...(r.healthSignal ? { healthSignal: r.healthSignal } : {})
        }
  }
  const event: ConnectorHandler = async (input: {
    subject: string
    body: string
    startIso?: string
    endIso?: string
  }): Promise<HandlerOutcome> => {
    const r = await createOutlookEventForConnector(input)
    // Success needs the readback-confirmed id and times; anything unconfirmed is effect_uncertain.
    return r.ok && r.id && r.startIso && r.endIso
      ? { ok: true, output: { id: r.id, verified: true, startIso: r.startIso, endIso: r.endIso } }
      : {
          ok: false,
          ...(r.uncertain || r.ok ? { refusal: 'effect_uncertain' as const } : {}),
          ...(r.error ? { error: r.error } : {}),
          ...(r.needsConsent ? { needsConsent: true } : {}),
          ...(r.healthSignal ? { healthSignal: r.healthSignal } : {})
        }
  }
  const today: ConnectorHandler = async (input: { tz: string }): Promise<HandlerOutcome> => {
    const r = await calendarTodayForConnector(input.tz)
    return r.ok
      ? { ok: true, output: { events: r.events ?? [] } }
      : {
          ok: false,
          ...(r.error ? { error: r.error } : {}),
          ...(r.needsConsent ? { needsConsent: true } : {}),
          ...(r.healthSignal ? { healthSignal: r.healthSignal } : {})
        }
  }
  const odooAuthenticate: ConnectorHandler = async (input: {
    baseUrl?: unknown
    db?: unknown
    login?: unknown
    password?: unknown
  }): Promise<HandlerOutcome> => {
    const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
    const baseUrl = text(input?.baseUrl).replace(/\/$/, '')
    const db = text(input?.db)
    const login = text(input?.login)
    const password = text(input?.password)
    if (!baseUrl || !db || !login || !password) {
      return { ok: false, error: 'Odoo needs a server URL, database, login, and password.' }
    }
    let endpoint: URL
    try {
      endpoint = new URL(`${baseUrl}/web/session/authenticate`)
    } catch {
      return { ok: false, error: 'Odoo server URL is not valid.' }
    }
    if (endpoint.protocol !== 'https:') return { ok: false, error: 'Odoo server URL must be https.' }
    const fetchImpl = deps.fetch ?? globalThis.fetch
    let res: Response
    try {
      res = await fetchImpl(endpoint.toString(), {
        method: 'POST',
        redirect: 'manual',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { db, login, password } })
      })
    } catch {
      return { ok: false, error: 'Odoo authentication failed.' }
    }
    if (res.status < 200 || res.status >= 300) return { ok: false, error: 'Odoo authentication failed.' }
    let parsed: unknown = null
    try {
      parsed = await res.json()
    } catch {
      parsed = null
    }
    const uid = odooSessionUid(parsed)
    if (uid === undefined) return { ok: false, error: 'Odoo authentication failed.' }
    return { ok: true, output: { uid } }
  }
  return {
    'outlook.calendar.today': today,
    'outlook.draft.create': draft,
    'outlook.event.create': event,
    'apple.calendar.event.create': createAppleEventCreateHandler(deps.eventKit ?? productionEventKit()),
    'odoo.session.authenticate': odooAuthenticate
  }
}
