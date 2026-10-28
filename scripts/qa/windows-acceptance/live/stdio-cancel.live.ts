/**
 * Live probe for the stdio-mcp-cancel part of the orphan-processes acceptance check (Windows only, run by the
 * acceptance runner through stdio-cancel.mjs).
 *
 * It drives the PRODUCTION custom-MCP stdio path end to end on a real Windows host, without Metis.exe:
 *   policy      readCustomMcpPolicy on a managed-config `customMcp` block: allowStdio, a pinned executable (path and
 *               SHA-256), and a `servers` entry pinning the tool and the exact argument vector
 *   gate        createStdioLauncher + the production Windows ACL probe (isPathAdminOnlyWritableAsync) on a real
 *               admin-only folder, the streamed hash, the pinned real path
 *   wire        createWire with the production spawnStdio and killTree (taskkill /T /F), the StdioTransport and the SDK
 *               client: initialize, tools/list, then a tools/call that the test server never answers
 * The test server (mcp-test-server.mjs) is the harness's own, run under a renamed copy of node.exe so that the pinned
 * file is not a shell or interpreter name.
 *
 * Modes (ACC_LIVE_MODE):
 *   cancel    abort the in-flight call (the caller's AbortSignal); write the observation file
 *   hardkill  once the call is in flight write the ready file, then terminate THIS process abruptly. The runner (not this
 *             process) takes the census afterwards.
 *
 * The observations are booleans, counts and closed words; the runner turns them into verdicts.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, vi } from 'vitest'
import { readCustomMcpPolicy } from '../../../../src/main/features/custom-mcp/policy'
import { createStdioLauncher, stdioTarget } from '../../../../src/main/features/custom-mcp/stdio-launch'
import { killTree } from '../../../../src/main/features/custom-mcp/win-spawn'
import { createWire } from '../../../../src/main/features/custom-mcp/wire'
import type { StdioChild } from '../../../../src/main/features/custom-mcp/stdio-transport'
import { createRegisteredStdioSpawn } from '../../../../src/main/features/custom-mcp/stdio-registered-spawn'
import { reapBootSidecars } from '../../../../src/main/infra/process/reaper'
import { configureSidecarRegistry, createSidecarRegistry } from '../../../../src/main/infra/process/registry'
import { isPathAdminOnlyWritableAsync } from '../../../../src/main/win-security'

vi.mock('electron')
vi.mock('../../../../src/main/logger', () => ({
  mainLog: { info: () => undefined, warn: () => undefined },
  auditLog: () => undefined
}))

const OUT = process.env.ACC_LIVE_OUT
const MODE =
  process.env.ACC_LIVE_MODE === 'hardkill' ? 'hardkill' : process.env.ACC_LIVE_MODE === 'reap' ? 'reap' : 'cancel'
const USERDATA = process.env.ACC_LIVE_USERDATA as string
const SERVER_MODE = process.env.ACC_LIVE_SERVER === 'stubborn' ? 'stubborn' : 'polite'
const SYS32 = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32')
const ICACLS = join(SYS32, 'icacls.exe')
const ADMINS = '*S-1-5-32-544'
const SYSTEM = '*S-1-5-18'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** pids of ping.exe right now (the test server's cmd.exe starts one; nothing else here does). */
function pingPids(): number[] {
  try {
    const text = execFileSync(join(SYS32, 'tasklist.exe'), ['/FI', 'IMAGENAME eq ping.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true
    })
    return text
      .split(/\r?\n/)
      .map((line) => /^"[^"]+","(\d+)"/.exec(line)?.[1])
      .filter((pid): pid is string => Boolean(pid))
      .map(Number)
  } catch {
    return []
  }
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await sleep(250)
  }
  return check()
}

describe.runIf(Boolean(OUT) && process.platform === 'win32')('stdio MCP cancel on a real Windows host', () => {
  it.runIf(MODE !== 'reap')('cancels (or is hard-killed) with a call in flight', async () => {
    const root = mkdtempSync(join(process.env.ProgramData || 'C:\\ProgramData', 'metis-acc-mcp-'))
    const dir = join(root, 'server')
    mkdirSync(dir)
    execFileSync(ICACLS, [dir, '/inheritance:r', '/grant:r', `${ADMINS}:(OI)(CI)F`, `${SYSTEM}:(OI)(CI)F`], {
      stdio: 'pipe',
      windowsHide: true
    })
    const exe = join(dir, 'acc-mcp-server.exe')
    const script = join(dir, 'mcp-test-server.mjs')
    copyFileSync(process.execPath, exe)
    copyFileSync(fileURLToPath(new URL('../mcp-test-server.mjs', import.meta.url)), script)
    execFileSync(ICACLS, [dir, '/setowner', ADMINS, '/T', '/Q'], { stdio: 'pipe', windowsHide: true })
    const realExe = realpathSync.native(exe)
    const pidsFile = join(dir, 'pids.json')
    // A temp-dir stand-in for the observation channel; the pids file lives in the admin-only folder.
    const obs: Record<string, unknown> = { mode: MODE, serverMode: SERVER_MODE }
    try {
      const sha256 = createHash('sha256').update(readFileSync(realExe)).digest('hex')
      const args = [script, SERVER_MODE, pidsFile]
      const policy = readCustomMcpPolicy(
        JSON.stringify({
          customMcp: {
            allowStdio: true,
            stdioExecutables: [{ path: realExe, sha256 }],
            servers: [{ command: { path: realExe, sha256, args }, tools: ['hold'] }]
          }
        }),
        null,
        false,
        'win32'
      )
      const launcher = createStdioLauncher({ aclTrusted: isPathAdminOnlyWritableAsync })
      const spec = { kind: 'stdio' as const, executable: realExe, args, env: {} }
      obs.pinned = launcher.pinned(spec, policy)
      const verdict = await launcher.verify(spec, policy)
      obs.verify = verdict.ok ? 'ok' : verdict.reason
      // The production registration: the same spawn wrapper the app's custom-MCP bootstrap uses, on a real registry.
      const registry = createSidecarRegistry(USERDATA)
      configureSidecarRegistry(registry)
      const registeredSpawn = createRegisteredStdioSpawn()
      const wire = createWire({
        stdio: {
          spawn: (command, a, options) => registeredSpawn(command, a, options) as unknown as StdioChild,
          killTree: (child) => killTree(child),
          graceMs: 2000
        }
      })
      const target = stdioTarget(launcher, spec, policy)
      const tools = (await wire.listTools(target)) as Array<{ name?: string }>
      obs.listedTools = tools.map((t) => t.name)

      const pingBefore = pingPids()
      const controller = new AbortController()
      let settled: 'pending' | 'rejected' | 'resolved' = 'pending'
      const call = wire.callTool({ ...target, signal: controller.signal }, 'hold', {}).then(
        () => {
          settled = 'resolved'
        },
        () => {
          settled = 'rejected'
        }
      )
      obs.inFlight = await waitFor(() => existsSync(pidsFile), 30_000)
      const pids = obs.inFlight ? (JSON.parse(readFileSync(pidsFile, 'utf8')) as Record<string, number>) : {}
      // ping.exe is a grandchild started by the server's cmd.exe (not by Node): the case a kill-on-close job cannot reach.
      let ping: number | undefined
      await waitFor(() => {
        ping = pingPids().find((pid) => !pingBefore.includes(pid))
        return ping !== undefined
      }, 10_000)
      if (ping !== undefined) pids.ping = ping
      obs.pingCaptured = ping !== undefined
      obs.pidsReported = Object.keys(pids).filter((k) => k !== 'mode').length
      if (MODE === 'hardkill') {
        // The descendant poll records ping.exe with its own identity; wait until it is in the registry file, as the
        // app would have had seconds of runtime for before a crash.
        obs.pingRegistered = await waitFor(() => {
          try {
            return readFileSync(registry.path, 'utf8')
              .split('\n')
              .some((line) => line.includes('"kind":"spawned"') && line.includes(`"pid":${ping}`))
          } catch {
            return false
          }
        }, 30_000)
        writeFileSync(OUT as string, JSON.stringify({ ...obs, pids, dir, ready: true }))
        // Abrupt end of the host: TerminateProcess, no cleanup, no 'exit' handlers.
        process.kill(process.pid, 'SIGKILL')
        await sleep(60_000)
        return
      }
      const aliveBefore = Object.values(pids).filter((p) => typeof p === 'number' && alive(p)).length
      controller.abort()
      await Promise.race([call, sleep(15_000)])
      obs.callSettled = settled
      const gone = await waitFor(
        () => Object.entries(pids).every(([k, p]) => k === 'mode' || !alive(p as number)),
        15_000
      )
      obs.aliveBeforeCancel = aliveBefore
      obs.allGoneAfterCancel = gone
      obs.survivors = Object.entries(pids).filter(([k, p]) => k !== 'mode' && alive(p as number)).length
    } catch (error) {
      obs.error = String((error as { name?: string })?.name ?? 'Error')
    } finally {
      if (MODE === 'cancel') {
        writeFileSync(OUT as string, JSON.stringify(obs))
        try {
          rmSync(root, { recursive: true, force: true })
        } catch {
          /* best effort on an ephemeral VM */
        }
      }
    }
  })
  it.runIf(MODE === 'reap')('runs the boot reaper over the registry the hard-killed host left', async () => {
    const audits: Array<{ event: string; reason?: unknown; name?: unknown }> = []
    await reapBootSidecars({
      userData: USERDATA,
      currentMain: { pid: process.pid, osStartTime: new Date().toISOString(), exeRealpath: process.execPath, args: [] },
      llamaServerRealpath: '',
      adapters: {
        // The legacy llama-server scan lists every process through a slow per-process query; it is not under test.
        listProcesses: async () => [],
        audit: (event, detail) => void audits.push({ event, reason: detail.reason, name: detail.name }),
        logSkip: () => undefined
      }
    })
    writeFileSync(
      OUT as string,
      JSON.stringify({
        reaped: audits.filter((a) => a.event === 'sidecar.reaped').map((a) => a.name),
        skipped: audits.filter((a) => a.event !== 'sidecar.reaped').map((a) => a.reason)
      })
    )
  })
})
