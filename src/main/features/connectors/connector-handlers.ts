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
  const githubConnect: ConnectorHandler = async (input: { token?: unknown }): Promise<HandlerOutcome> => {
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    if (!token) return { ok: false, error: 'GitHub needs a personal access token.' }
    const endpoint = 'https://api.githubcopilot.com/mcp/'
    const fetchImpl = deps.fetch ?? globalThis.fetch
    const post = async (payload: Record<string, unknown>): Promise<unknown> => {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      })
      if (res.status < 200 || res.status >= 300) return null
      try {
        return await res.json()
      } catch {
        return null
      }
    }
    try {
      const initialized = await post({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'metis', version: '1.0.0' }
        }
      })
      const initRecord =
        initialized && typeof initialized === 'object' ? (initialized as Record<string, unknown>) : null
      if (!initRecord?.result || initRecord.error) return { ok: false, error: 'GitHub MCP handshake failed.' }
      await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
      const listed = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
      const listedRecord = listed && typeof listed === 'object' ? (listed as Record<string, unknown>) : null
      const result = listedRecord?.result
      const tools = result && typeof result === 'object' ? (result as Record<string, unknown>).tools : undefined
      if (!Array.isArray(tools) || listedRecord?.error) return { ok: false, error: 'GitHub MCP did not list tools.' }
      const names = tools
        .filter(
          (tool): tool is { name: string } =>
            !!tool && typeof tool === 'object' && typeof (tool as { name?: unknown }).name === 'string'
        )
        .map((tool) => tool.name)
      return { ok: true, output: { tools: names } }
    } catch {
      return { ok: false, error: 'GitHub MCP handshake failed.' }
    }
  }
  const slackAuth: ConnectorHandler = async (input: { token?: unknown }): Promise<HandlerOutcome> => {
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    if (!token) return { ok: false, error: 'Slack needs a bot token.' }
    const fetchImpl = deps.fetch ?? globalThis.fetch
    try {
      const res = await fetchImpl('https://slack.com/api/auth.test', {
        method: 'POST',
        redirect: 'manual',
        headers: { accept: 'application/json', authorization: `Bearer ${token}` }
      })
      if (res.status < 200 || res.status >= 300) return { ok: false, error: 'Slack auth.test failed.' }
      let parsed: unknown = null
      try {
        parsed = await res.json()
      } catch {
        parsed = null
      }
      const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
      const team = record?.ok === true && typeof record.team === 'string' ? record.team.trim() : ''
      if (!team) return { ok: false, error: 'Slack auth.test did not return a workspace.' }
      return { ok: true, output: { team } }
    } catch {
      return { ok: false, error: 'Slack auth.test failed.' }
    }
  }
  const gitlabUser: ConnectorHandler = async (input: {
    baseUrl?: unknown
    token?: unknown
  }): Promise<HandlerOutcome> => {
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    const baseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim().replace(/\/$/, '') : ''
    if (!token || !baseUrl) return { ok: false, error: 'GitLab needs a server URL and a personal access token.' }
    let endpoint: URL
    try {
      endpoint = new URL(`${baseUrl}/api/v4/user`)
    } catch {
      return { ok: false, error: 'GitLab server URL is not valid.' }
    }
    if (endpoint.protocol !== 'https:') return { ok: false, error: 'GitLab server URL must be https.' }
    const fetchImpl = deps.fetch ?? globalThis.fetch
    try {
      const res = await fetchImpl(endpoint.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/json', 'PRIVATE-TOKEN': token }
      })
      if (res.status < 200 || res.status >= 300) return { ok: false, error: 'GitLab current-user lookup failed.' }
      let parsed: unknown = null
      try {
        parsed = await res.json()
      } catch {
        parsed = null
      }
      const username =
        parsed && typeof parsed === 'object' && typeof (parsed as { username?: unknown }).username === 'string'
          ? (parsed as { username: string }).username.trim()
          : ''
      if (!username) return { ok: false, error: 'GitLab did not return a username.' }
      return { ok: true, output: { username } }
    } catch {
      return { ok: false, error: 'GitLab current-user lookup failed.' }
    }
  }
  return {
    'outlook.calendar.today': today,
    'outlook.draft.create': draft,
    'outlook.event.create': event,
    'apple.calendar.event.create': createAppleEventCreateHandler(deps.eventKit ?? productionEventKit()),
    'odoo.session.authenticate': odooAuthenticate,
    'github.mcp.connect': githubConnect,
    'slack.auth.test': slackAuth,
    'gitlab.user.current': gitlabUser
  }
}
