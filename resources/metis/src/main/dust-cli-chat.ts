/**
 * Spotlight Ref → managed Dust CLI.
 *
 * Official non-interactive invoke (Dust CLI 0.4.5):
 *   dust chat --sId GOr913Zr5V -m "<prompt>"
 * Also -a "Spotlight Ref": 0.4.5's -m path selects by agent name, not --sId
 * (NonInteractiveChat.agentSearch = flags.agent). Headless auth is --key + --workspaceId
 * (or DUST_API_KEY + DUST_WORKSPACE_ID). Never --with-tools / -t.
 */

import { spawn } from 'node:child_process'
import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DUST_SPOTLIGHT_REF_AGENT_ID } from '@shared/ipc'
import { MANAGED_NODE_MISSING_CLI_ERROR, humanizeNpmInstallError } from '@shared/managed-npm'
import { dustAgentUnavailableMessage } from '@shared/quick-actions'
import { installManagedCli, managedCliEntry, type CliInstallProgress } from './cli-installer'
import { ensureManagedNode, resolveManagedNode, vcredistExePath, vcredistQuietArgs } from './managed-node'
import { killWindowsProcessTree } from './cli'
import { onDeviceSendRefusal } from './on-device-intent'

export const DUST_SPOTLIGHT_REF_AGENT_NAME = 'Spotlight Ref'
export const DUST_MANAGED_CLI_ID = 'dust' as const

export type DustChatKind = 'missing-cli' | 'missing-agent' | 'auth' | 'ok' | 'error'

export interface DustChatArgvOpts {
  sId?: string
  message: string
  agentName?: string
  projectName?: string
}

/** Build the argv AFTER the entry script. Never includes --with-tools / -t. */
export function buildDustSpotlightChatArgv(opts: DustChatArgvOpts): string[] {
  const sId = (opts.sId || DUST_SPOTLIGHT_REF_AGENT_ID).trim()
  const args = ['chat', '--sId', sId, '-m', opts.message, '--noUpdateCheck']
  const name = (opts.agentName || DUST_SPOTLIGHT_REF_AGENT_NAME).trim()
  if (name) args.push('-a', name)
  const project = (opts.projectName || '').trim()
  if (project) args.push('--projectName', project)
  return args
}

export function dustChatEnv(opts: { apiKey?: string; workspaceId?: string }): Record<string, string> {
  const env: Record<string, string> = { CI: '1' }
  if (opts.apiKey) env.DUST_API_KEY = opts.apiKey
  if (opts.workspaceId) env.DUST_WORKSPACE_ID = opts.workspaceId
  return env
}

/** Forbidden flags — auto-approve every tool. Must never appear on the Spotlight Ref spawn. */
export function dustChatArgvHasWithTools(args: readonly string[]): boolean {
  return args.some((a) => a === '--with-tools' || a === '-t' || a === '--withTools')
}

export function classifyDustCliChatFailure(text: string, opts?: { cliInstalled?: boolean }): DustChatKind {
  const blob = text.toLowerCase()
  if (!opts?.cliInstalled || /cannot find|enoent|not installed|no such file.*dust|managed dust cli/i.test(text)) {
    if (/enoent|not installed|cannot find|no such file/i.test(blob)) return 'missing-cli'
  }
  if (/agent not found|no agent found matching|no agents available|agent with sid .* not found/i.test(blob)) {
    return 'missing-agent'
  }
  if (/authentication required|run `dust login`|re-log/i.test(blob)) return 'auth'
  return 'error'
}

export function spotlightRefMissingCliMessage(): string {
  return 'The Dust CLI is not installed yet. Open Settings → AI and click Set up Dust to install it, or wait — Métis can install it now.'
}

export function spotlightRefMissingAgentMessage(): string {
  return 'The past deals agent is not in this workspace.'
}

export function messageForDustCliKind(kind: DustChatKind, fallback: string): string {
  if (kind === 'missing-cli') return spotlightRefMissingCliMessage()
  if (kind === 'missing-agent') return spotlightRefMissingAgentMessage()
  if (kind === 'auth')
    return 'Dust is not signed in. Open Settings → AI and click Set up Dust to install the CLI and sign in.'
  return fallback
}

/** JSON stdout from `dust chat -m` (see Dust CLI SKILL.md). */
export function parseDustChatStdout(stdout: string): { agentAnswer?: string; error?: string; raw: string } {
  const trimmed = stdout.trim()
  if (!trimmed) return { raw: stdout }
  const tryParse = (s: string): { agentAnswer?: string; error?: string } | null => {
    try {
      const obj = JSON.parse(s) as { agentAnswer?: unknown; error?: unknown }
      const agentAnswer = typeof obj.agentAnswer === 'string' ? obj.agentAnswer : undefined
      const error = typeof obj.error === 'string' ? obj.error : undefined
      if (agentAnswer || error) return { agentAnswer, error }
    } catch {
      /* not json */
    }
    return null
  }
  const direct = tryParse(trimmed)
  if (direct) return { ...direct, raw: stdout }
  const lastBrace = trimmed.lastIndexOf('{')
  if (lastBrace >= 0) {
    const sliced = tryParse(trimmed.slice(lastBrace))
    if (sliced) return { ...sliced, raw: stdout }
  }
  const errLine = trimmed.match(/Error:\s*(.+)/)
  if (errLine) return { error: errLine[1].trim(), raw: stdout }
  return { raw: stdout, agentAnswer: trimmed }
}

export function projectNameForDataAndAiAsk(prompt: string, projectNames: readonly string[]): string | undefined {
  if (!/\bdata\b.*\bai\b|\bai\b.*\bdata\b|data and ai/i.test(prompt)) return undefined
  const exact = projectNames.find((n) => n.trim().toLowerCase() === 'data and ai')
  if (exact) return exact
  return undefined
}

export interface DustCliSpawnPlan {
  command: string
  args: string[]
  env: Record<string, string>
}

/**
 * How to spawn the managed Dust CLI: always the vendored managed Node (so keytar loads). With no managed
 * Node the plan is an honest 'missing-node' error — never Electron-as-node.
 */
export function planManagedDustSpawn(cliArgs: string[]): DustCliSpawnPlan | { error: 'missing-cli' | 'missing-node' } {
  const found = managedCliEntry('dust')
  if (!found) return { error: 'missing-cli' }
  const node = resolveManagedNode()
  if (!node) return { error: 'missing-node' }
  return { command: node.node, args: [found.entry, ...cliArgs], env: {} }
}

/**
 * Write a tiny ESM seeder next to the installed CLI so keytar (same Node ABI) stores the Métis session.
 * `--clear-if-match` is the inverse (D9-3): it deletes the three dust-cli items, but only when the stored
 * access_token is the very token Métis seeded (DUST_API_KEY). A different token is the user's own CLI
 * session and is left alone; keytar failing to load simply exits non-zero.
 */
export function writeDustKeytarSeedScript(packageDir: string): string {
  const dest = join(packageDir, '.metis-seed-session.mjs')
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(
    dest,
    [
      'import keytar from "keytar"',
      'const token = process.env.DUST_API_KEY',
      'const workspace = process.env.DUST_WORKSPACE_ID',
      'const [region] = process.argv.slice(2)',
      'if (region === "--clear-if-match") {',
      '  const stored = token ? await keytar.getPassword("dust-cli", "access_token") : null',
      '  if (stored && stored === token) {',
      '    for (const account of ["access_token", "workspace_sid", "region"]) await keytar.deletePassword("dust-cli", account)',
      '    console.log("cleared")',
      '  } else console.log("kept")',
      '  process.exit(0)',
      '}',
      'if (!token || !workspace) { console.error("missing token or workspace"); process.exit(2) }',
      'await keytar.setPassword("dust-cli", "access_token", token)',
      'await keytar.setPassword("dust-cli", "workspace_sid", workspace)',
      'if (region) await keytar.setPassword("dust-cli", "region", region)',
      'console.log("ok")'
    ].join('\n'),
    'utf8'
  )
  return dest
}

export function dustRegionFromBaseUrl(baseUrl: string | undefined): string {
  return baseUrl && /eu\.dust\.tt/i.test(baseUrl) ? 'europe-west1' : 'us-central1'
}

export async function ensureManagedDustCli(
  onProgress?: (p: CliInstallProgress) => void
): Promise<{ ok: true; entry: string; version: string } | { ok: false; error: string }> {
  if (process.platform === 'win32') {
    const redist = vcredistExePath()
    if (redist) {
      await new Promise<void>((resolve) => {
        const child = spawn(redist, vcredistQuietArgs(), { windowsHide: true, stdio: 'ignore' })
        const t = setTimeout(() => {
          child.kill()
          resolve()
        }, 120_000)
        child.once('close', () => {
          clearTimeout(t)
          resolve()
        })
        child.once('error', () => {
          clearTimeout(t)
          resolve()
        })
      })
    }
  }
  try {
    await ensureManagedNode()
  } catch (e) {
    return { ok: false, error: humanizeNpmInstallError(e) }
  }
  const existing = managedCliEntry('dust')
  if (existing) return { ok: true, entry: existing.entry, version: existing.version }
  try {
    const installed = await installManagedCli('dust', onProgress ?? (() => {}))
    return { ok: true, entry: installed.entry, version: installed.version }
  } catch (e) {
    return { ok: false, error: humanizeNpmInstallError(e) }
  }
}

/**
 * The token Disconnect may clean out of the shared dust-cli keychain, or '' when it must not touch it. Only a
 * session Métis minted itself (OAuth) was seeded by Métis. A session imported from the user's own CLI
 * ("Import CLI session") holds the user's own login, so it is never cleaned, even though the tokens match.
 * Read the origin BEFORE the disconnect resets it.
 */
export function seededDustTokenForDisconnect(origin: string | undefined, token: string): string {
  return origin === 'oauth' ? token : ''
}

/**
 * Disconnect cleanup (D9-3): the Spotlight seed copies Métis's Dust token into the global `dust-cli`
 * keychain service, which survives a disconnect. Remove those items, but only while they still hold
 * `token` (Métis's token as it was before the key was cleared). Never throws and tolerates a missing CLI:
 * nothing seeded means nothing to clean.
 */
export async function clearSeededDustCliSession(token: string): Promise<{ cleared: boolean }> {
  if (!token || process.env.ASKTOTO_LOCAL_KEYSTORE === '1') return { cleared: false }
  const found = managedCliEntry('dust')
  if (!found) return { cleared: false }
  try {
    const plan = planManagedDustSpawn([])
    if ('error' in plan) return { cleared: false }
    const seed = writeDustKeytarSeedScript(dirname(found.entry))
    return await new Promise<{ cleared: boolean }>((resolve) => {
      const child = spawn(plan.command, [seed, '--clear-if-match'], {
        env: { ...process.env, ...plan.env, ...dustChatEnv({ apiKey: token }) },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let out = ''
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8')
      })
      const t = setTimeout(() => {
        killWindowsProcessTree(child.pid)
        child.kill('SIGTERM')
        resolve({ cleared: false })
      }, 15_000)
      child.once('close', (code) => {
        clearTimeout(t)
        resolve({ cleared: code === 0 && out.includes('cleared') })
      })
      child.once('error', () => {
        clearTimeout(t)
        resolve({ cleared: false })
      })
    })
  } catch {
    return { cleared: false }
  }
}

const CHAT_TIMEOUT_MS = 180_000

export async function runManagedDustChat(opts: {
  message: string
  apiKey: string
  workspaceId: string
  baseUrl?: string
  projectName?: string
  onProgress?: (p: CliInstallProgress) => void
  signal?: AbortSignal
}): Promise<{ ok: true; text: string } | { ok: false; kind: DustChatKind; error: string }> {
  if (opts.signal?.aborted) return { ok: false, kind: 'error', error: 'Dust chat canceled.' }
  if (process.env.ASKTOTO_LOCAL_KEYSTORE === '1') {
    return { ok: false, kind: 'error', error: 'Dust CLI is not used while the local keystore is on.' }
  }
  const ensured = await ensureManagedDustCli(opts.onProgress)
  if (opts.signal?.aborted) return { ok: false, kind: 'error', error: 'Dust chat canceled.' }
  if (!ensured.ok) {
    return { ok: false, kind: 'missing-cli', error: messageForDustCliKind('missing-cli', ensured.error) }
  }

  const argv = buildDustSpotlightChatArgv({
    sId: DUST_SPOTLIGHT_REF_AGENT_ID,
    message: opts.message,
    agentName: DUST_SPOTLIGHT_REF_AGENT_NAME,
    projectName: opts.projectName
  })
  if (dustChatArgvHasWithTools(argv)) {
    return { ok: false, kind: 'error', error: 'Refusing to spawn Dust chat with --with-tools.' }
  }

  const plan = planManagedDustSpawn(argv)
  if ('error' in plan) {
    if (plan.error === 'missing-node') return { ok: false, kind: 'error', error: MANAGED_NODE_MISSING_CLI_ERROR }
    return { ok: false, kind: 'missing-cli', error: spotlightRefMissingCliMessage() }
  }

  const env = {
    ...process.env,
    ...plan.env,
    ...dustChatEnv({ apiKey: opts.apiKey, workspaceId: opts.workspaceId })
  }

  const packageDir = dirname(ensured.entry)
  const seed = writeDustKeytarSeedScript(packageDir)
  if (existsSync(seed) && opts.apiKey && opts.workspaceId) {
    await new Promise<void>((resolve) => {
      // MQA-315: process command lines are visible to process-inspection tools. The child already
      // receives these credentials through its dedicated environment, never argv or the script file.
      const child = spawn(plan.command, [seed, dustRegionFromBaseUrl(opts.baseUrl)], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      const t = setTimeout(() => {
        killWindowsProcessTree(child.pid)
        child.kill('SIGTERM')
        resolve()
      }, 15_000)
      child.once('close', () => {
        clearTimeout(t)
        resolve()
      })
      child.once('error', () => {
        clearTimeout(t)
        resolve()
      })
    })
  }

  if (opts.signal?.aborted) return { ok: false, kind: 'error', error: 'Dust chat canceled.' }
  // The CLI install and the session seed above can take a while: read the on-device choice again right before
  // the spawn that carries the message.
  const onDevice = onDeviceSendRefusal()
  if (onDevice) return { ok: false, kind: 'error', error: onDevice }
  return new Promise((resolve) => {
    const child = spawn(plan.command, plan.args, {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString('utf8')
    })
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString('utf8')
    })
    let done = false
    const finish = (code: number | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      const parsed = parseDustChatStdout(stdout)
      const blob = `${stdout}\n${stderr}\n${parsed.error || ''}`
      if (parsed.agentAnswer && parsed.agentAnswer.trim()) {
        resolve({ ok: true, text: parsed.agentAnswer.trim() })
        return
      }
      const kind = classifyDustCliChatFailure(blob, { cliInstalled: true })
      const fallback = parsed.error || stderr.trim() || stdout.trim() || `Dust CLI exited ${code ?? '?'}`
      resolve({
        ok: false,
        kind,
        error: messageForDustCliKind(kind, fallback)
      })
    }
    const timer = setTimeout(() => {
      killWindowsProcessTree(child.pid)
      child.kill('SIGTERM')
      finish(null)
    }, CHAT_TIMEOUT_MS)
    child.once('close', (code) => finish(code))
    child.once('error', (err) => {
      const kind = classifyDustCliChatFailure(err.message, { cliInstalled: false })
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok: false, kind, error: messageForDustCliKind(kind, err.message) })
    })
  })
}

export { dustAgentUnavailableMessage }
