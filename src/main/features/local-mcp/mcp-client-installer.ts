import { access, copyFile, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { McpClientId, McpClientStatus } from '@shared/local-tools'

const METIS_SERVER_KEY = 'metis'

export interface ClientDescriptor {
  id: McpClientId
  label: string
  format: 'json' | 'toml'
  rootKey: 'mcpServers' | 'servers'
  resolvePath(env: InstallerEnv): string
}

export interface InstallerEnv {
  homeDir: string
  platform: NodeJS.Platform
  appDataDir?: string
  now?: () => Date
}

export interface InstallMcpServerSpec {
  url: string
  bearerToken: string
}

export interface ClientModifyResult {
  clientId: McpClientId
  configPath: string
  installed: boolean
  backupPath?: string
}

function defaultEnv(partial?: Partial<InstallerEnv>): InstallerEnv {
  const homeDir = partial?.homeDir ?? homedir()
  const platform = partial?.platform ?? process.platform
  const appDataDir =
    partial?.appDataDir ??
    (platform === 'win32' ? (process.env.APPDATA ?? join(homeDir, 'AppData', 'Roaming')) : undefined)
  return { homeDir, platform, appDataDir, now: partial?.now ?? (() => new Date()) }
}

function appSupportPath(env: InstallerEnv, appFolder: string, relSegments: string[]): string {
  if (env.platform === 'darwin') {
    return join(env.homeDir, 'Library', 'Application Support', appFolder, ...relSegments)
  }
  if (env.platform === 'win32') {
    const base = env.appDataDir ?? join(env.homeDir, 'AppData', 'Roaming')
    return join(base, appFolder, ...relSegments)
  }
  return join(env.homeDir, '.config', appFolder, ...relSegments)
}

export const MCP_CLIENT_DESCRIPTORS: readonly ClientDescriptor[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    format: 'json',
    rootKey: 'mcpServers',
    resolvePath: (env) => join(env.homeDir, '.claude.json')
  },
  {
    id: 'codex',
    label: 'Codex',
    format: 'toml',
    rootKey: 'mcpServers',
    resolvePath: (env) => join(env.homeDir, '.codex', 'config.toml')
  },
  {
    id: 'cursor',
    label: 'Cursor',
    format: 'json',
    rootKey: 'mcpServers',
    resolvePath: (env) => join(env.homeDir, '.cursor', 'mcp.json')
  },
  {
    id: 'vscode',
    label: 'VS Code',
    format: 'json',
    rootKey: 'servers',
    resolvePath: (env) => appSupportPath(env, 'Code', ['User', 'mcp.json'])
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    format: 'json',
    rootKey: 'mcpServers',
    resolvePath: (env) => join(env.homeDir, '.codeium', 'windsurf', 'mcp_config.json')
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    format: 'json',
    rootKey: 'mcpServers',
    resolvePath: (env) => join(env.homeDir, '.gemini', 'antigravity', 'mcp_config.json')
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    format: 'json',
    rootKey: 'mcpServers',
    resolvePath: (env) => appSupportPath(env, 'Claude', ['claude_desktop_config.json'])
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    format: 'json',
    rootKey: 'mcpServers',
    resolvePath: (env) => join(env.homeDir, '.gemini', 'settings.json')
  }
]

const DESCRIPTOR_BY_ID = new Map<McpClientId, ClientDescriptor>(MCP_CLIENT_DESCRIPTORS.map((d) => [d.id, d]))

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function formatBackupStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

async function createBackupIfPresent(configPath: string, now: () => Date): Promise<string | undefined> {
  if (!(await pathExists(configPath))) return undefined
  const backupPath = `${configPath}.metis-backup-${formatBackupStamp(now())}.bak`
  await copyFile(configPath, backupPath)
  return backupPath
}

async function writeAtomic(configPath: string, content: string): Promise<void> {
  await mkdir(dirname(configPath), { recursive: true })
  const tempPath = `${configPath}.metis-tmp-${process.pid}-${Date.now()}`
  await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 })
  await rename(tempPath, configPath)
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function stripTomlSection(content: string, sectionHeader: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let skipping = false
  const exactHeader = `[${sectionHeader}]`
  const subHeaderPrefix = `[${sectionHeader}.`
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (trimmed === exactHeader || trimmed.startsWith(subHeaderPrefix)) {
        skipping = true
        continue
      }
      skipping = false
    }
    if (!skipping) out.push(line)
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
}

function hasTomlMetisSection(content: string): boolean {
  return /^\s*\[mcp_servers\.metis\]\s*$/m.test(content)
}

function buildTomlMetisBlock(spec: InstallMcpServerSpec): string {
  return [
    '[mcp_servers.metis]',
    `url = "${escapeTomlString(spec.url)}"`,
    '',
    '[mcp_servers.metis.http_headers]',
    `Authorization = "Bearer ${escapeTomlString(spec.bearerToken)}"`
  ].join('\n')
}

function buildJsonServerEntry(descriptor: ClientDescriptor, spec: InstallMcpServerSpec): Record<string, unknown> {
  const headers = { Authorization: `Bearer ${spec.bearerToken}` }
  if (descriptor.id === 'vscode') {
    return { type: 'http', url: spec.url, headers }
  }
  return { url: spec.url, headers }
}

async function readJsonObject(configPath: string): Promise<Record<string, unknown>> {
  if (!(await pathExists(configPath))) return {}
  const raw = await readFile(configPath, 'utf8')
  if (!raw.trim()) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${configPath}`)
  }
  return parsed as Record<string, unknown>
}

/** Only an address of the kind Métis writes: a "metis" entry that points elsewhere was made by hand. */
const OWN_URL = /^http:\/\/127\.0\.0\.1:\d+\/mcp$/

/** Reads, or rewrites in place, the address and key of the Métis sections. Every other line stays as it is. */
function mapTomlMetis(raw: string, visit: (field: 'url' | 'Authorization', value: string) => string): string {
  let section = ''
  return raw
    .split('\n')
    .map((line) => {
      const header = /^\s*\[([^\]]+)\]/.exec(line)
      if (header) section = header[1]!.trim()
      const field =
        section === 'mcp_servers.metis' ? 'url' : section === 'mcp_servers.metis.http_headers' ? 'Authorization' : null
      if (!field) return line
      const assignment = new RegExp(`^(\\s*${field}\\s*=\\s*")([^"]*)`)
      return line.replace(assignment, (_all, head: string, value: string) => head + visit(field, value))
    })
    .join('\n')
}

/** The Métis entry of one program's file, or null when it has none. Throws on a file that is not a JSON object. */
function readMetisEntry(desc: ClientDescriptor, raw: string): { url?: unknown; authorization?: unknown } | null {
  if (desc.format === 'toml') {
    if (!hasTomlMetisSection(raw)) return null
    const found: { url?: string; authorization?: string } = {}
    mapTomlMetis(raw, (field, value) => {
      found[field === 'url' ? 'url' : 'authorization'] = value
      return value
    })
    return found
  }
  if (!raw.trim()) return null
  const root: unknown = JSON.parse(raw)
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new SyntaxError('Not a JSON object')
  const map = (root as Record<string, unknown>)[desc.rootKey]
  if (!map || typeof map !== 'object' || Array.isArray(map) || !(METIS_SERVER_KEY in map)) return null
  const entry = (map as Record<string, { url?: unknown; headers?: { Authorization?: unknown } } | null>)[
    METIS_SERVER_KEY
  ]
  return { url: entry?.url, authorization: entry?.headers?.Authorization }
}

/**
 * The server has a new key at every start: put it, and the address, into the entries Métis installed.
 * No backup and nothing else touched. A file that cannot be read or written is left alone, and its
 * program then shows as to be installed again.
 */
export async function refreshMcpClients(spec: InstallMcpServerSpec, partialEnv?: Partial<InstallerEnv>): Promise<void> {
  const env = defaultEnv(partialEnv)
  const authorization = `Bearer ${spec.bearerToken}`
  for (const desc of MCP_CLIENT_DESCRIPTORS) {
    try {
      const configPath = desc.resolvePath(env)
      const raw = await readFile(configPath, 'utf8')
      const entry = readMetisEntry(desc, raw)
      if (!entry || typeof entry.url !== 'string' || !OWN_URL.test(entry.url)) continue
      if (typeof entry.authorization !== 'string') continue
      const next =
        desc.format === 'toml'
          ? mapTomlMetis(raw, (field) => (field === 'url' ? spec.url : authorization))
          : raw
              .replace(JSON.stringify(entry.authorization), JSON.stringify(authorization))
              .replace(JSON.stringify(entry.url), JSON.stringify(spec.url))
      const written = readMetisEntry(desc, next)
      if (next === raw || written?.url !== spec.url || written.authorization !== authorization) continue
      // A file that is a link (kept in a dotfiles folder) stays one.
      await writeAtomic(await realpath(configPath), next)
    } catch {
      // Left alone.
    }
  }
}

/** `current` is the running server's address and key. An entry holding others, or any entry while no server runs
 *  (the next one has a new key), cannot connect. */
export async function detectMcpClients(
  partialEnv?: Partial<InstallerEnv>,
  current?: InstallMcpServerSpec
): Promise<McpClientStatus[]> {
  const env = defaultEnv(partialEnv)
  const results: McpClientStatus[] = []
  for (const desc of MCP_CLIENT_DESCRIPTORS) {
    const configPath = desc.resolvePath(env)
    const filePresent = await pathExists(configPath)
    const parentPresent = filePresent || (await pathExists(dirname(configPath)))
    let installed = false
    let outdated = false
    let detail: string | undefined
    if (filePresent) {
      try {
        const entry = readMetisEntry(desc, await readFile(configPath, 'utf8'))
        installed = entry !== null
        outdated = Boolean(
          entry && (!current || entry.url !== current.url || entry.authorization !== `Bearer ${current.bearerToken}`)
        )
      } catch (error) {
        detail =
          error instanceof SyntaxError
            ? 'Métis cannot read it as JSON, so it was left as it is.'
            : 'Métis cannot open this file.'
      }
    }
    results.push({
      id: desc.id,
      label: desc.label,
      detected: parentPresent,
      installed,
      ...(outdated ? { outdated } : {}),
      configPath,
      ...(detail ? { detail } : {})
    })
  }
  return results
}

export async function installMcpClient(
  clientId: McpClientId,
  spec: InstallMcpServerSpec,
  partialEnv?: Partial<InstallerEnv>
): Promise<ClientModifyResult> {
  const desc = DESCRIPTOR_BY_ID.get(clientId)
  if (!desc) throw new Error(`Unknown MCP client: ${clientId}`)
  const env = defaultEnv(partialEnv)
  const configPath = desc.resolvePath(env)
  const backupPath = await createBackupIfPresent(configPath, env.now!)

  if (desc.format === 'toml') {
    const existing = (await pathExists(configPath)) ? await readFile(configPath, 'utf8') : ''
    const cleaned = stripTomlSection(existing, 'mcp_servers.metis')
    const block = buildTomlMetisBlock(spec)
    const next = cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`
    await writeAtomic(configPath, next)
    return { clientId, configPath, installed: true, backupPath }
  }

  const root = await readJsonObject(configPath)
  const existingMap = root[desc.rootKey]
  const servers: Record<string, unknown> =
    existingMap && typeof existingMap === 'object' && !Array.isArray(existingMap)
      ? { ...(existingMap as Record<string, unknown>) }
      : {}
  servers[METIS_SERVER_KEY] = buildJsonServerEntry(desc, spec)
  const nextRoot = { ...root, [desc.rootKey]: servers }
  await writeAtomic(configPath, `${JSON.stringify(nextRoot, null, 2)}\n`)
  return { clientId, configPath, installed: true, backupPath }
}

export async function uninstallMcpClient(
  clientId: McpClientId,
  partialEnv?: Partial<InstallerEnv>
): Promise<ClientModifyResult> {
  const desc = DESCRIPTOR_BY_ID.get(clientId)
  if (!desc) throw new Error(`Unknown MCP client: ${clientId}`)
  const env = defaultEnv(partialEnv)
  const configPath = desc.resolvePath(env)
  if (!(await pathExists(configPath))) {
    return { clientId, configPath, installed: false }
  }
  const backupPath = await createBackupIfPresent(configPath, env.now!)

  if (desc.format === 'toml') {
    const existing = await readFile(configPath, 'utf8')
    const cleaned = stripTomlSection(existing, 'mcp_servers.metis')
    await writeAtomic(configPath, cleaned ? `${cleaned}\n` : '')
    return { clientId, configPath, installed: false, backupPath }
  }

  const root = await readJsonObject(configPath)
  const existingMap = root[desc.rootKey]
  if (existingMap && typeof existingMap === 'object' && !Array.isArray(existingMap)) {
    const servers = { ...(existingMap as Record<string, unknown>) }
    delete servers[METIS_SERVER_KEY]
    const nextRoot = { ...root, [desc.rootKey]: servers }
    await writeAtomic(configPath, `${JSON.stringify(nextRoot, null, 2)}\n`)
  }
  return { clientId, configPath, installed: false, backupPath }
}
