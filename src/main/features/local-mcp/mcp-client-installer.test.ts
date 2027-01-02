import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  detectMcpClients,
  installMcpClient,
  MCP_CLIENT_DESCRIPTORS,
  refreshMcpClients,
  uninstallMcpClient,
  type InstallerEnv
} from './mcp-client-installer'

describe('mcp-client-installer', () => {
  let homeDir = ''
  let env: InstallerEnv

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'metis-mcp-installer-'))
    env = {
      homeDir,
      platform: 'darwin',
      now: () => new Date('2026-12-08T20:00:00.000Z')
    }
  })

  afterEach(async () => {
    if (homeDir) await rm(homeDir, { recursive: true, force: true })
  })

  it('detects all 8 supported AI clients cleanly', async () => {
    await mkdir(join(homeDir, '.cursor'), { recursive: true })
    await writeFile(join(homeDir, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: {} }))

    const clients = await detectMcpClients(env)
    expect(clients).toHaveLength(8)
    expect(clients.map((c) => c.id)).toEqual(MCP_CLIENT_DESCRIPTORS.map((d) => d.id))
    const cursor = clients.find((c) => c.id === 'cursor')
    expect(cursor?.detected).toBe(true)
    expect(cursor?.installed).toBe(false)
  })

  it('merges non-destructively into JSON config with backup and uninstalls cleanly', async () => {
    const claudePath = join(homeDir, '.claude.json')
    const initial = {
      theme: 'dark',
      mcpServers: {
        existingServer: { url: 'https://other.example/mcp' }
      }
    }
    await writeFile(claudePath, JSON.stringify(initial, null, 2))

    const spec = { url: 'http://127.0.0.1:19224/mcp', bearerToken: 'tok123' }
    const installed = await installMcpClient('claude-code', spec, env)
    expect(installed.installed).toBe(true)
    expect(installed.backupPath).toContain('.metis-backup-2026-12-08T20-00-00-000Z.bak')

    // Backup preserves original file exactly
    const backupContent = JSON.parse(await readFile(installed.backupPath!, 'utf8'))
    expect(backupContent).toEqual(initial)

    // Updated config preserves theme and existingServer
    const updated = JSON.parse(await readFile(claudePath, 'utf8'))
    expect(updated.theme).toBe('dark')
    expect(updated.mcpServers.existingServer).toEqual({ url: 'https://other.example/mcp' })
    expect(updated.mcpServers.metis).toEqual({
      url: 'http://127.0.0.1:19224/mcp',
      headers: { Authorization: 'Bearer tok123' }
    })

    const detectedAfterInstall = await detectMcpClients(env)
    expect(detectedAfterInstall.find((c) => c.id === 'claude-code')?.installed).toBe(true)

    const removed = await uninstallMcpClient('claude-code', env)
    expect(removed.installed).toBe(false)
    expect(removed.backupPath).toBeTruthy()
    const afterRemove = JSON.parse(await readFile(claudePath, 'utf8'))
    expect(afterRemove.theme).toBe('dark')
    expect(afterRemove.mcpServers.existingServer).toEqual({ url: 'https://other.example/mcp' })
    expect(afterRemove.mcpServers.metis).toBeUndefined()
  })

  it('handles Codex TOML config install, update, and uninstall without deleting other sections', async () => {
    const codexDir = join(homeDir, '.codex')
    const codexPath = join(codexDir, 'config.toml')
    await mkdir(codexDir, { recursive: true })
    await writeFile(
      codexPath,
      ['model = "gpt-5"', '', '[mcp_servers.docs]', 'url = "https://docs.example/mcp"', ''].join('\n')
    )

    const spec = { url: 'http://127.0.0.1:19224/mcp', bearerToken: 'codex-secret' }
    const res = await installMcpClient('codex', spec, env)
    expect(res.installed).toBe(true)
    expect(res.backupPath).toBeTruthy()

    const toml = await readFile(codexPath, 'utf8')
    expect(toml).toContain('model = "gpt-5"')
    expect(toml).toContain('[mcp_servers.docs]')
    expect(toml).toContain('[mcp_servers.metis]')
    expect(toml).toContain('Authorization = "Bearer codex-secret"')

    const clients = await detectMcpClients(env)
    expect(clients.find((c) => c.id === 'codex')?.installed).toBe(true)

    await uninstallMcpClient('codex', env)
    const after = await readFile(codexPath, 'utf8')
    expect(after).toContain('model = "gpt-5"')
    expect(after).toContain('[mcp_servers.docs]')
    expect(after).not.toContain('[mcp_servers.metis]')
  })

  it('writes VS Code servers key and Gemini CLI mcpServers key cleanly from scratch', async () => {
    const spec = { url: 'http://127.0.0.1:19224/mcp', bearerToken: 'token-abc' }
    const vscodeRes = await installMcpClient('vscode', spec, env)
    expect(vscodeRes.backupPath).toBeUndefined()
    const vscodeJson = JSON.parse(await readFile(vscodeRes.configPath, 'utf8'))
    expect(vscodeJson.servers.metis).toEqual({
      type: 'http',
      url: spec.url,
      headers: { Authorization: 'Bearer token-abc' }
    })

    const geminiRes = await installMcpClient('gemini-cli', spec, env)
    const geminiJson = JSON.parse(await readFile(geminiRes.configPath, 'utf8'))
    expect(geminiJson.mcpServers.metis.url).toBe(spec.url)
  })

  it('writes the new key into its own entries only, keeps the rest byte for byte and makes no backup', async () => {
    const old = { url: 'http://127.0.0.1:19224/mcp', bearerToken: 'old-key' }
    const next = { url: 'http://127.0.0.1:19224/mcp', bearerToken: 'new-key' }
    const claude = await installMcpClient('claude-code', old, env)
    const codexPath = join(homeDir, '.codex', 'config.toml')
    await mkdir(join(homeDir, '.codex'), { recursive: true })
    await writeFile(codexPath, 'model = "x"\r\n\r\n[mcp_servers.other]\r\nurl = "http://127.0.0.1:1/x"\r\n')
    await installMcpClient('codex', old, env)
    await mkdir(join(homeDir, '.cursor'), { recursive: true })
    await writeFile(join(homeDir, '.cursor', 'mcp.json'), '{ this is not json')
    const byHand =
      '{"mcpServers":{"metis":{"url":"https://elsewhere.example/mcp","headers":{"Authorization":"Bearer mine"}}}}'
    await mkdir(join(homeDir, '.gemini'), { recursive: true })
    await writeFile(join(homeDir, '.gemini', 'settings.json'), byHand)
    const claudeBefore = await readFile(claude.configPath, 'utf8')
    const codexBefore = await readFile(codexPath, 'utf8')
    const filesBefore = (await readdir(homeDir, { recursive: true })).sort()
    const stale = await detectMcpClients(env, next)
    expect(stale.find((c) => c.id === 'claude-code')).toMatchObject({ installed: true, outdated: true })

    await refreshMcpClients(next, env)

    expect(await readFile(claude.configPath, 'utf8')).toBe(claudeBefore.replace('old-key', 'new-key'))
    expect(await readFile(codexPath, 'utf8')).toBe(codexBefore.replace('old-key', 'new-key'))
    expect(await readFile(join(homeDir, '.cursor', 'mcp.json'), 'utf8')).toBe('{ this is not json')
    expect(await readFile(join(homeDir, '.gemini', 'settings.json'), 'utf8')).toBe(byHand)
    expect((await readdir(homeDir, { recursive: true })).sort()).toEqual(filesBefore)
    const current = await detectMcpClients(env, next)
    for (const id of ['claude-code', 'codex']) {
      expect(current.find((c) => c.id === id)?.outdated).toBeUndefined()
    }
  })

  it('says why a file it cannot read was left alone', async () => {
    await mkdir(join(homeDir, '.cursor'), { recursive: true })
    await writeFile(join(homeDir, '.cursor', 'mcp.json'), '[1]')
    const cursor = (await detectMcpClients(env)).find((c) => c.id === 'cursor')
    expect(cursor?.detail).toBe('Métis cannot read it as JSON, so it was left as it is.')
  })
})
