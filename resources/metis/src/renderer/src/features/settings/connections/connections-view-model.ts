import { CUSTOM_MCP_ID, type CustomMcpToolView, type CustomMcpView } from '@shared/custom-mcp'
import type { McpConnection } from '@shared/mcp-connections'
import type { M365StatusName, M365StatusViewDto } from '@shared/m365'
import { SPOTLIGHT_REF_ID } from '@shared/live-coach/sources'
import type { CoachSourceStatus } from '@shared/live-coach/sources'

/**
 * One row per connection across the four stores. Coach source rows are not a fifth store:
 * a built-in that is also an action source is listed once. A failed coach list does not drop the others.
 */

export type ConnectionKind = 'builtin' | 'custom' | 'm365' | 'operator'
export type ConnectionStatus =
  | 'On'
  | 'Needs review'
  | 'Off'
  | 'Degraded'
  | 'Blocked by your organisation'
  | 'Managed by Operator'

export interface ScopeChipModel {
  on: boolean
  disabled: boolean
  locked: boolean
  reason: 'coach-off' | null
}

export interface ConnectionRowModel {
  id: string
  kind: ConnectionKind
  name: string
  status: ConnectionStatus
  rule: string | null
  target: string
  tools: string[]
  ask: ScopeChipModel | null
  coach: ScopeChipModel | null
  removable: boolean
  coachSlot: boolean
  coachSourceId: string | null
  researchableTools: string[]
  catalogId: string | null
  /** Catalog tile shows a check and opens this row. */
  linked: boolean
}

export interface OperatorServerInput {
  id: string
  kind: string
  label: string
  tools: string[]
}

export interface ConnectionSettingsSlice {
  liveCoach: boolean
  liveCoachSources?: Record<string, boolean>
  managedKeys?: readonly string[]
}

export interface ConnectionStores {
  mcpConnections: readonly McpConnection[]
  custom: readonly CustomMcpView[]
  m365: M365StatusViewDto | null
  operator: readonly OperatorServerInput[]
  /** Null when the coach list failed or has not loaded. Empty is a successful empty answer. */
  coachSources: readonly CoachSourceStatus[] | null
  settings: ConnectionSettingsSlice
}

const TOOL = /^[A-Za-z0-9_.-]{1,64}$/
const RULE = /^customMcp\.[A-Za-z][A-Za-z0-9]{0,48}$/
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function plain(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(UNSAFE, '').trim().slice(0, max)
}

function toolNames(names: readonly unknown[]): string[] {
  if (!Array.isArray(names)) return []
  const out: string[] = []
  for (const name of names) {
    const clean = plain(name, 64)
    if (clean && out.length < 64) out.push(clean)
  }
  return out
}

/** Hostname only. Userinfo, path and query never leave this function. */
export function publicHost(endpoint: string): string {
  if (typeof endpoint !== 'string' || !endpoint) return ''
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return ''
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
  const host = url.hostname
  if (!host || host.length > 253 || host.includes('..')) return ''
  return HOST.test(host) ? host : ''
}

function safeHost(target: string): string {
  if (target === 'This device') return target
  if (target.length > 253 || /[/\\@\s]/.test(target) || target.includes('..')) return ''
  return HOST.test(target) ? target : ''
}

function catalogIdOf(view: CustomMcpView): string | null {
  const value = (view as { catalogId?: unknown }).catalogId
  return typeof value === 'string' && /^[a-z][a-z0-9-]{1,31}$/.test(value) ? value : null
}

function ruleOf(view: CustomMcpView): string | null {
  return view.rule && RULE.test(view.rule) ? view.rule : null
}

function customStatus(view: CustomMcpView): ConnectionStatus {
  if (view.state === 'policy_blocked') return 'Blocked by your organisation'
  if (view.state === 'degraded') return 'Degraded'
  if (view.state === 'enabled') return view.health === 'failing' ? 'Degraded' : 'On'
  if (view.state === 'disabled') return 'Off'
  return 'Needs review'
}

function m365Status(status: M365StatusName): ConnectionStatus | null {
  if (status === 'connected') return 'On'
  if (status === 'expired' || status === 'needs_admin_consent') return 'Needs review'
  if (status === 'blocked_by_policy') return 'Blocked by your organisation'
  return null
}

export function researchableToolNames(view: Pick<CustomMcpView, 'tools'>): string[] {
  const tools: readonly CustomMcpToolView[] = Array.isArray(view.tools) ? view.tools : []
  return tools
    .filter((tool) => tool.effect === 'read' && tool.allowed && tool.researchable && TOOL.test(tool.name))
    .map((tool) => tool.name)
}

function askChip(view: CustomMcpView, names: readonly string[]): ScopeChipModel | null {
  if (names.length === 0) return null
  const on = names.every((name) => view.tools.some((tool) => tool.name === name && tool.research))
  return { on, disabled: view.state !== 'enabled', locked: false, reason: null }
}

function coachChip(on: boolean, liveCoach: boolean, locked: boolean, usable: boolean): ScopeChipModel {
  return {
    on,
    disabled: !liveCoach || locked || !usable,
    locked,
    reason: liveCoach ? null : 'coach-off'
  }
}

function linkedFor(kind: ConnectionKind, status: ConnectionStatus): boolean {
  if (kind === 'operator') return false
  if (kind === 'm365' || kind === 'builtin') return status === 'On'
  return status !== 'Needs review'
}

function hasReadTool(tools: readonly CustomMcpToolView[]): boolean {
  return tools.some((tool) => tool.effect === 'read' && tool.allowed)
}

export function connectionRows(input: ConnectionStores): ConnectionRowModel[] {
  const saved = input.settings.liveCoachSources ?? {}
  const locked = (input.settings.managedKeys ?? []).includes('liveCoachSources')
  const liveCoach = input.settings.liveCoach === true
  const rows: ConnectionRowModel[] = []
  // Coach sources are read only to prove a built-in is not listed twice. They never add a row.
  void input.coachSources
  const connections = Array.isArray(input.mcpConnections) ? input.mcpConnections : []
  const customViews = Array.isArray(input.custom) ? input.custom : []
  const operators = Array.isArray(input.operator) ? input.operator : []

  for (const conn of connections) {
    if (conn.id !== 'bidstack' && conn.id !== 'clickup' && conn.id !== 'plane') continue
    if (rows.some((row) => row.id === conn.id)) continue
    const status: ConnectionStatus = conn.connected ? 'On' : 'Off'
    const name = plain(conn.label, 60) || conn.id
    rows.push({
      id: conn.id,
      kind: 'builtin',
      name,
      status,
      rule: null,
      target: publicHost(conn.endpointUrl),
      tools: toolNames(conn.tools as readonly unknown[]),
      ask: null,
      coach: coachChip(saved[conn.id] === true, liveCoach, locked, conn.connected),
      removable: true,
      coachSlot: false,
      coachSourceId: conn.id,
      researchableTools: [],
      catalogId: null,
      linked: linkedFor('builtin', status)
    })
  }

  for (const view of customViews) {
    if (typeof view?.id !== 'string' || !CUSTOM_MCP_ID.test(view.id)) continue
    if (rows.some((row) => row.id === view.id)) continue
    const status = customStatus(view)
    const catalogId = catalogIdOf(view)
    const slot = catalogId === SPOTLIGHT_REF_ID
    const tools: CustomMcpToolView[] = Array.isArray(view.tools) ? view.tools : []
    const names = researchableToolNames({ tools })
    const usable =
      (view.state === 'enabled' || view.state === 'degraded') && (hasReadTool(tools) || names.length > 0)
    const sourceId = slot ? SPOTLIGHT_REF_ID : view.id
    rows.push({
      id: view.id,
      kind: 'custom',
      name: plain(view.label, 60) || 'Connection',
      status,
      rule: ruleOf(view),
      target: view.transport === 'stdio' ? 'This device' : safeHost(view.target),
      tools: toolNames(tools.map((tool) => tool.name)),
      ask: askChip(view, names),
      coach: coachChip(saved[sourceId] === true, liveCoach, locked, usable),
      removable: true,
      coachSlot: slot,
      coachSourceId: sourceId,
      researchableTools: names,
      catalogId,
      linked: linkedFor('custom', status)
    })
  }

  if (input.m365) {
    const status = m365Status(input.m365.status)
    if (status) {
      rows.push({
        id: 'm365',
        kind: 'm365',
        name: 'Microsoft 365',
        status,
        rule: null,
        target: '',
        tools: toolNames(input.m365.grantedScopes),
        ask: null,
        coach: null,
        removable: true,
        coachSlot: false,
        coachSourceId: null,
        researchableTools: [],
        catalogId: null,
        linked: linkedFor('m365', status)
      })
    }
  }

  for (const server of operators) {
    const clean = server.id.replace(/[^A-Za-z0-9._:-]/g, '')
    if (!clean || clean.length > 80 || clean.includes('..')) continue
    const id = `operator:${clean}`
    if (rows.some((row) => row.id === id)) continue
    rows.push({
      id,
      kind: 'operator',
      name: plain(server.label, 60) || 'Connection',
      status: 'Managed by Operator',
      rule: null,
      target: '',
      tools: toolNames(server.tools),
      ask: null,
      coach: null,
      removable: false,
      coachSlot: false,
      coachSourceId: null,
      researchableTools: [],
      catalogId: null,
      linked: false
    })
  }

  return rows.slice(0, 40)
}
