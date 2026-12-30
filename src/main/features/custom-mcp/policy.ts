import { CUSTOM_MCP_CATALOG_ID, CUSTOM_MCP_MAX_TOOLS, entraScopeBoundToServer } from '@shared/custom-mcp'
import { assertAllowedM365Scope } from '@shared/m365-scopes'
import { actionDigest } from '../../action-guard'
import { canonicalCommand, canonicalUrl } from './canonical'

/** Resolved enterprise policy for custom MCP servers. Only the admin-managed file can grant. */
export interface CustomMcpPolicy {
  allow: boolean
  allowStdio: boolean
  stdioExecutables: ReadonlyArray<{ path: string; sha256: string }>
  allowPrivateNetwork: boolean
  /** null = no host restriction beyond the egress guard. */
  allowedHosts: readonly string[] | null
  maxTools: number
  /** The admin's per-organisation server allowlist. null = no list, which admits nothing (default deny). */
  servers: ReadonlyArray<PolicyServer> | null
  /** A managed file has a `customMcp` block: only the servers it lists run, a person's own servers included. */
  companyDecides: boolean
  /** Distinct kill switch: refuses every custom MCP call and the m365 source. */
  killSwitch: boolean
  /** Built-in Microsoft 365 read source (narrow per-user read scopes only; there is no SharePoint switch). */
  m365: { enabled: boolean }
  /** The rule a blanket denial names (`allow:false`, the kill switch, or an invalid block). */
  deniedRule?: string
}

/** One allowlisted server. `tools` / `scopes` null = no restriction beyond the other checks. Lists are sorted. */
type PolicyDisplay = { label?: string; catalog?: string }

export type PolicyServer =
  | ({ kind: 'url'; url: string; tools: string[] | null; scopes: string[] | null } & PolicyDisplay)
  | ({
      kind: 'command'
      path: string
      sha256: string
      tools: string[] | null
      scopes: string[] | null
      /**
       * The exact argument vector the pin admits: a registration's args must equal it. For node mode `path`/`sha256`
       * name the script and `args` are the arguments AFTER the script. Absent = args unpinned (never for an
       * interpreter/shell, which the launcher refuses without it).
       */
      args?: string[]
      /** Exact environment variable names the admin allows this server to be given (never a loader/interpreter hook). */
      envKeys?: string[]
    } & PolicyDisplay)

const DEFAULT_M365: { enabled: boolean } = Object.freeze({ enabled: false })

/**
 * The default is DENY (owner decision (a), 2026-10-26 17:20 BRT): with no admin policy file, or an admin block without
 * a `servers` list, no server is admitted (`customMcp.notConfigured`). An admin enables servers per organisation.
 */
const DEFAULT_POLICY: CustomMcpPolicy = Object.freeze({
  allow: false,
  deniedRule: 'customMcp.notConfigured',
  allowStdio: false,
  stdioExecutables: Object.freeze([]) as ReadonlyArray<{ path: string; sha256: string }>,
  allowPrivateNetwork: false,
  allowedHosts: null,
  maxTools: CUSTOM_MCP_MAX_TOOLS,
  servers: null,
  companyDecides: false,
  killSwitch: false,
  m365: DEFAULT_M365
})

const DENY_INVALID: CustomMcpPolicy = Object.freeze({
  ...DEFAULT_POLICY,
  allow: false,
  companyDecides: true,
  deniedRule: 'customMcp.invalid'
})

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Extract the `customMcp` block. `undefined` = absent, `null` = present but unusable. */
function block(raw: string | null): Record<string, unknown> | undefined | null {
  if (raw === null) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (!('customMcp' in parsed)) return undefined
  return isRecord(parsed.customMcp) ? parsed.customMcp : null
}

const hostList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((h) => typeof h === 'string')
    ? (value as string[]).map((h) => h.trim().toLowerCase()).filter(Boolean)
    : null

const SHA256 = /^[a-f0-9]{64}$/i

/** Optional string list: absent/null = null (no restriction), malformed = 'bad'. Sorted and de-duplicated. */
function optList(value: unknown, accept: (v: string) => boolean = () => true): string[] | null | 'bad' {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value)) return 'bad'
  if (!value.every((v) => typeof v === 'string' && v.trim() !== '' && v.length <= 256 && accept(v.trim()))) return 'bad'
  return [...new Set((value as string[]).map((v) => v.trim()))].sort()
}

/**
 * Owner decision (c): only the exact m365 allowlist (openid, profile, offline_access, User.Read, Mail.Read,
 * Calendars.Read, Files.Read) is accepted in any policy list. One source of truth: `assertAllowedM365Scope`.
 * Everything else (Mail.Send, Notes.Create, Sites.Selected, *.All, ReadWrite, .default, qualified URLs) is refused,
 * except a delegated Entra scope for one remote MCP resource on a URL server (api://<guid>/<name> listed for that
 * server, or https://<host>/<name> whose host is bound to the server's own host). The m365 check is separate.
 */
const m365Scope = (scope: string): boolean => {
  try {
    assertAllowedM365Scope(scope)
    return true
  } catch {
    return false
  }
}
const narrowScope =
  (serverUrl: string | null) =>
  (scope: string): boolean =>
    m365Scope(scope) || (serverUrl !== null && entraScopeBoundToServer(scope, serverUrl))

/** A server URL with a query or fragment can never be an exact canonical match (a gateway may route on it). */
const hasQueryOrFragment = (raw: string): boolean => {
  if (/[?#]/.test(raw)) return true
  try {
    const u = new URL(raw)
    return u.search !== '' || u.hash !== ''
  } catch {
    return false
  }
}

/** The pinned argument vector: order and duplicates kept (it is compared exactly). Absent = null, malformed = 'bad'. */
function commandArgs(value: unknown): string[] | null | 'bad' {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value) || value.length > 64) return 'bad'
  return value.every((a) => typeof a === 'string' && !a.includes('\0') && a.length <= 4096) ? [...value] : 'bad'
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function commandEnvKeys(value: unknown): string[] | null | 'bad' {
  return optList(value, (k) => ENV_NAME.test(k))
}

/** Control, bidi and other characters that can hide or reorder a tile label. */
function unsafeLabelChar(text: string): boolean {
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true
    if (cp >= 0x200b && cp <= 0x200f) return true
    if (cp >= 0x2028 && cp <= 0x202e) return true
    if (cp >= 0x2060 && cp <= 0x206f) return true
    if (cp === 0x061c || cp === 0xfeff) return true
  }
  return false
}

/** Absent is fine. A present label must be a trimmed 1-60 character string with nothing hidden in it. */
function parseServerLabel(value: unknown): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const label = value.trim()
  if (label.length < 1 || label.length > 60 || unsafeLabelChar(label)) return null
  return label
}

function parseCatalogId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !CUSTOM_MCP_CATALOG_ID.test(value)) return null
  return value
}

function parseServers(value: unknown, platform: NodeJS.Platform): PolicyServer[] | null {
  if (!Array.isArray(value)) return null
  const out: PolicyServer[] = []
  for (const item of value) {
    if (!isRecord(item)) return null
    const label = parseServerLabel(item.label)
    const catalog = parseCatalogId(item.catalog)
    if (label === null || catalog === null) return null
    const display = {
      ...(label ? { label } : {}),
      ...(catalog ? { catalog } : {})
    }
    const tools = optList(item.tools)
    const scopeUrl = typeof item.url === 'string' ? canonicalUrl(item.url) : null
    const scopes = optList(item.scopes, narrowScope(scopeUrl?.startsWith('https://') ? scopeUrl : null))
    if (tools === 'bad' || scopes === 'bad') return null
    const hasUrl = item.url !== undefined
    const hasCommand = item.command !== undefined
    if (hasUrl === hasCommand) return null
    if (hasUrl) {
      if (typeof item.url !== 'string' || hasQueryOrFragment(item.url)) return null
      const url = canonicalUrl(item.url)
      if (!url?.startsWith('https://')) return null
      out.push({ kind: 'url', url, tools, scopes, ...display })
    } else {
      const c = item.command
      if (!isRecord(c) || typeof c.path !== 'string' || !c.path.trim() || typeof c.sha256 !== 'string') return null
      if (!SHA256.test(c.sha256)) return null
      const args = commandArgs(c.args)
      const envKeys = commandEnvKeys(c.envKeys)
      if (args === 'bad' || envKeys === 'bad') return null
      out.push({
        kind: 'command',
        path: canonicalCommand(c.path.trim(), platform),
        sha256: c.sha256.toLowerCase(),
        tools,
        scopes,
        ...(args ? { args } : {}),
        ...(envKeys ? { envKeys } : {}),
        ...display
      })
    }
  }
  return out
}

function parseM365(value: unknown): { enabled: boolean } | null {
  if (!isRecord(value) || typeof value.enabled !== 'boolean') return null
  // The SharePoint switch is gone (owner decision (c)); a file that still sets it fails closed rather than being guessed at.
  if (value.sharePoint !== undefined) return null
  return { enabled: value.enabled }
}

/** Identity of an allowlist entry (canonical URL, or canonical path plus pinned hash). */
export const serverKey = (s: PolicyServer): string =>
  s.kind === 'url' ? `url:${s.url}` : `cmd:${s.path}:${s.sha256}${s.args ? `:args:${JSON.stringify(s.args)}` : ''}`

const narrowList = (a: readonly string[] | null, b: readonly string[] | null): string[] | null =>
  a === null ? (b === null ? null : [...b]) : b === null ? [...a] : a.filter((x) => b.includes(x))

/**
 * The user's list can only keep admin entries (and shrink their tools and scopes).
 * Label and catalog stay the admin's; a user file cannot add or replace them.
 */
function narrowServers(admin: readonly PolicyServer[] | null, user: readonly PolicyServer[]): PolicyServer[] {
  if (admin === null) return [...user]
  const out: PolicyServer[] = []
  for (const a of admin) {
    const u = user.find((x) => serverKey(x) === serverKey(a))
    if (u) out.push({ ...a, tools: narrowList(a.tools, u.tools), scopes: narrowList(a.scopes, u.scopes) })
  }
  return out
}

function parseAdmin(b: Record<string, unknown>, platform: NodeJS.Platform): CustomMcpPolicy | null {
  const bool = (key: string, fallback: boolean): boolean | null =>
    b[key] === undefined ? fallback : typeof b[key] === 'boolean' ? b[key] : null
  const allow = bool('allow', true)
  const allowStdio = bool('allowStdio', false)
  const allowPrivateNetwork = bool('allowPrivateNetwork', false)
  if (allow === null || allowStdio === null || allowPrivateNetwork === null) return null

  const stdioExecutables: Array<{ path: string; sha256: string }> = []
  if (b.stdioExecutables !== undefined) {
    if (!Array.isArray(b.stdioExecutables)) return null
    for (const item of b.stdioExecutables) {
      if (!isRecord(item) || typeof item.path !== 'string' || typeof item.sha256 !== 'string') return null
      if (!/^[a-f0-9]{64}$/i.test(item.sha256)) return null
      stdioExecutables.push({ path: item.path, sha256: item.sha256.toLowerCase() })
    }
  }
  let allowedHosts: string[] | null = null
  if (b.allowedHosts !== undefined && b.allowedHosts !== null) {
    allowedHosts = hostList(b.allowedHosts)
    if (!allowedHosts) return null
  }
  let maxTools = CUSTOM_MCP_MAX_TOOLS
  if (b.maxTools !== undefined) {
    if (typeof b.maxTools !== 'number' || !Number.isInteger(b.maxTools) || b.maxTools < 0) return null
    maxTools = Math.min(b.maxTools, CUSTOM_MCP_MAX_TOOLS)
  }
  let servers: PolicyServer[] | null = null
  if (b.servers !== undefined && b.servers !== null) {
    servers = parseServers(b.servers, platform)
    if (!servers) return null
  }
  const killSwitch = bool('killSwitch', false)
  if (killSwitch === null) return null
  let m365 = DEFAULT_M365
  if (b.m365 !== undefined) {
    const parsed = parseM365(b.m365)
    if (!parsed) return null
    m365 = parsed
  }
  const base = {
    allowStdio,
    stdioExecutables,
    allowPrivateNetwork,
    allowedHosts,
    maxTools,
    servers,
    companyDecides: true,
    m365
  }
  if (killSwitch) return { ...base, allow: false, killSwitch: true, deniedRule: 'customMcp.killSwitch' }
  if (!allow) return { ...base, allow, killSwitch: false, deniedRule: 'customMcp.allow' }
  // No servers list = nothing is admitted (default deny).
  if (servers === null) return { ...base, allow: false, killSwitch: false, deniedRule: 'customMcp.notConfigured' }
  return { ...base, allow, killSwitch: false }
}

/** `customMcp.url` when a servers list is in force and this URL has a query or fragment, else null. */
export const urlShapeRefusal = (policy: CustomMcpPolicy, rawUrl: string): string | null =>
  policy.servers !== null && hasQueryOrFragment(rawUrl) ? 'customMcp.url' : null

/**
 * Allowlist lookup for an https server. `listed:false` = a list exists and this URL is not on it. `entry` is the
 * matching entry (null when there is no list, so nothing further restricts it).
 */
export function listedHttpsServer(
  policy: CustomMcpPolicy,
  rawUrl: string
): { listed: true; entry: PolicyServer | null } | { listed: false } {
  if (policy.servers === null) return { listed: false }
  if (urlShapeRefusal(policy, rawUrl)) return { listed: false }
  const url = canonicalUrl(rawUrl)
  const entry = url === null ? undefined : policy.servers.find((s) => s.kind === 'url' && s.url === url)
  return entry ? { listed: true, entry } : { listed: false }
}

/** Does the admin's entry for this server name the entra scope? No entry or no scopes list = no (default deny). */
export const scopeListed = (entry: PolicyServer | null, scope: string): boolean =>
  entry !== null && entry.scopes !== null && entry.scopes.includes(scope)

/** Is this tool allowed by the server's own tools list (no list = every tool)? */
export const toolListed = (entry: PolicyServer | null, tool: string): boolean =>
  entry === null || entry.tools === null || entry.tools.includes(tool)

/**
 * The rule that keeps people from using servers of their own (Settings, Connections), or null while that is their own
 * choice. A company that says anything about tool servers decides alone: only the servers on its list run.
 */
export const ownServersRefusal = (policy: CustomMcpPolicy): string | null =>
  policy.companyDecides ? (policy.deniedRule ?? 'customMcp.serverNotListed') : null

/** Why the built-in Microsoft 365 read source may not run, or null. The kill switch applies to it as well. */
export function m365Refusal(policy: CustomMcpPolicy): string | null {
  if (policy.killSwitch) return 'customMcp.killSwitch'
  if (policy.deniedRule === 'customMcp.invalid') return 'customMcp.invalid'
  return policy.m365.enabled ? null : 'customMcp.m365'
}

/**
 * Admin managed config (trusted) can grant; the per-user managed file can only restrict: `allow:false`, a
 * smaller `maxTools`, or an `allowedHosts` list that narrows (never widens) the admin's. A malformed block in
 * either source fails closed naming `customMcp.invalid`. `adminUnusable` means an admin file exists but could not be
 * read, trusted or validated: that is not "no admin policy", so it denies (null content alone means absent).
 */
export function readCustomMcpPolicy(
  adminRaw: string | null,
  userRaw: string | null,
  adminUnusable = false,
  /** Injected so Windows path pinning is testable on any host. */
  platform: NodeJS.Platform = process.platform
): CustomMcpPolicy {
  if (adminUnusable) return DENY_INVALID
  const adminBlock = block(adminRaw)
  if (adminBlock === null) return DENY_INVALID
  let policy: CustomMcpPolicy = DEFAULT_POLICY
  if (adminBlock) {
    const parsed = parseAdmin(adminBlock, platform)
    if (!parsed) return DENY_INVALID
    policy = parsed
  }

  const userBlock = block(userRaw)
  if (userBlock === null) return DENY_INVALID
  if (!userBlock) return policy
  policy = { ...policy, companyDecides: true }
  // Everything below can only narrow. Malformed restrictions fail closed rather than being ignored.
  if (userBlock.killSwitch !== undefined && typeof userBlock.killSwitch !== 'boolean') return DENY_INVALID
  if (userBlock.servers !== undefined && userBlock.servers !== null) {
    const userServers = parseServers(userBlock.servers, platform)
    if (!userServers) return DENY_INVALID
    // Only an admin list can admit servers: a user list narrows it and never supplies one.
    if (policy.servers !== null) policy = { ...policy, servers: narrowServers(policy.servers, userServers) }
  }
  if (userBlock.m365 !== undefined) {
    const userM365 = parseM365(userBlock.m365)
    if (!userM365) return DENY_INVALID
    policy = {
      ...policy,
      m365: {
        enabled: policy.m365.enabled && userM365.enabled
      }
    }
  }
  if (userBlock.killSwitch === true) {
    return { ...policy, allow: false, killSwitch: true, deniedRule: 'customMcp.killSwitch' }
  }
  if (userBlock.allow === false) {
    return { ...policy, allow: false, deniedRule: policy.allow ? 'customMcp.allow' : policy.deniedRule }
  }
  if (typeof userBlock.maxTools === 'number' && Number.isInteger(userBlock.maxTools) && userBlock.maxTools >= 0) {
    policy = { ...policy, maxTools: Math.min(policy.maxTools, userBlock.maxTools) }
  }
  const userHosts = hostList(userBlock.allowedHosts)
  if (userHosts) {
    const adminHosts = policy.allowedHosts
    policy = {
      ...policy,
      allowedHosts: adminHosts === null ? userHosts : userHosts.filter((h) => adminHosts.includes(h))
    }
  }
  return policy
}

/** Stable digest of everything that decides what a registration may do. */
export function policyDigest(policy: CustomMcpPolicy): string {
  return actionDigest({
    kind: 'custom-mcp-policy',
    allow: policy.allow,
    allowStdio: policy.allowStdio,
    stdioExecutables: [...policy.stdioExecutables].sort((a, b) => a.path.localeCompare(b.path)),
    allowPrivateNetwork: policy.allowPrivateNetwork,
    allowedHosts: policy.allowedHosts ? [...policy.allowedHosts].sort() : null,
    maxTools: policy.maxTools,
    servers: policy.servers
      ? policy.servers
          .map((server) => {
            const { label: _label, ...rest } = server // `catalog` counts: it decides what the server is sent
            return { ...rest, key: serverKey(server) }
          })
          .sort((a, b) => a.key.localeCompare(b.key))
      : null,
    killSwitch: policy.killSwitch,
    m365: policy.m365
  })
}
