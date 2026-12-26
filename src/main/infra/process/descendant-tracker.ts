/**
 * Registers the descendants of a registered process (a custom-MCP stdio server) while it runs, so the boot reaper can
 * kill the ones a crash or hard kill leaves behind. Windows keeps no parent link once an intermediate process dies
 * (a grandchild started by cmd.exe outlives the host and its parent chain is gone), so descendants are recorded
 * with their own verified identity (pid, start time, executable, arguments) while the chain is still intact. The
 * reaper then treats each like any other sidecar record. A descendant younger than one poll when the host dies is
 * not covered.
 */
import { execFileAsync, getProcessIdentity, type ProcessIdentity, type SidecarRegistry } from './registry'
import { refuseWinHelper, winHelperSpec } from './win-helper'
import { WINDOWS_POWERSHELL } from '../../win-security'

export interface ProcessLink {
  readonly pid: number
  readonly ppid: number
}

export interface DescendantAdapters {
  readonly getIdentity: (pid: number) => Promise<ProcessIdentity | null>
}

/** Every pid whose parent chain, through live processes, leads to `rootPid` (the root itself excluded). */
export function descendantsOf(rootPid: number, links: readonly ProcessLink[]): number[] {
  const byParent = new Map<number, number[]>()
  for (const link of links) {
    if (link.pid === link.ppid) continue
    byParent.set(link.ppid, [...(byParent.get(link.ppid) ?? []), link.pid])
  }
  const out: number[] = []
  const seen = new Set<number>([rootPid])
  const queue = [rootPid]
  while (queue.length > 0) {
    for (const child of byParent.get(queue.shift() as number) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      out.push(child)
      queue.push(child)
    }
  }
  return out
}

export function parseLinks(text: string): ProcessLink[] {
  const out: ProcessLink[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (match) out.push({ pid: Number(match[1]), ppid: Number(match[2]) })
  }
  return out
}

/** The PowerShell form of the one Windows listing per tick: pid and parent pid of every process. */
export const WINDOWS_LINKS_SCRIPT =
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'

/** The listing from Métis's own program, or null when there is none or it failed. A working listing is never empty:
 *  it holds at least this process. */
async function listProgramLinks(): Promise<ProcessLink[] | null> {
  const program = winHelperSpec('process-links')
  if (!program) return null
  try {
    const { stdout } = await execFileAsync(program.command, program.args, {
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true
    })
    const links = parseLinks(stdout)
    if (links.length > 0) return links
    refuseWinHelper('process-links', 'no process in the answer')
  } catch (error) {
    refuseWinHelper('process-links', String((error as { code?: unknown }).code ?? (error as Error).name))
  }
  return null
}

export async function listProductionLinks(): Promise<ProcessLink[]> {
  if (process.platform === 'win32') {
    const links = await listProgramLinks()
    if (links) return links
    const { stdout } = await execFileAsync(
      WINDOWS_POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LINKS_SCRIPT],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true }
    )
    return parseLinks(stdout)
  }
  const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 5_000 })
  return parseLinks(stdout)
}

export const productionDescendantAdapters: DescendantAdapters = {
  getIdentity: (pid) => getProcessIdentity(pid)
}

export interface DescendantTracker {
  /** One look at the tree in `links` (the shared listing); records every descendant not seen before. Never throws. */
  readonly poll: (links: readonly ProcessLink[]) => Promise<void>
  /** The root ended in an orderly way: closes the records of every descendant seen. */
  readonly stop: () => void
}

export function createDescendantTracker(deps: {
  registry: Pick<SidecarRegistry, 'recordObserved' | 'recordExited'>
  name: string
  rootPid: number
  adapters?: DescendantAdapters
}): DescendantTracker {
  const adapters = deps.adapters ?? productionDescendantAdapters
  const recorded = new Set<number>()
  const attempted = new Set<number>()
  let polling = false
  let stopped = false
  let rootStart: number | null = null
  return {
    async poll(links) {
      if (polling || stopped) return
      polling = true
      try {
        if (rootStart === null) {
          const root = await adapters.getIdentity(deps.rootPid)
          const parsed = root && root.pid === deps.rootPid ? Date.parse(root.osStartTime) : Number.NaN
          if (Number.isNaN(parsed)) return
          rootStart = parsed
        }
        const tree = descendantsOf(deps.rootPid, links)
        const treePids = new Set<number>([deps.rootPid, ...tree])
        for (const pid of tree) {
          if (stopped) return
          if (attempted.has(pid)) continue
          attempted.add(pid)
          const identity = await adapters.getIdentity(pid)
          // The listing is a snapshot: by the time the identity is read, the pid may belong to an unrelated process.
          // Record only a process whose own parent is in the tree and that started no earlier than the root.
          if (stopped || !identity || identity.pid !== pid) continue
          if (identity.ppid === undefined || !treePids.has(identity.ppid)) continue
          const started = Date.parse(identity.osStartTime)
          if (Number.isNaN(started) || started < rootStart) continue
          deps.registry.recordObserved(deps.name, identity)
          recorded.add(pid)
        }
      } catch {
        /* best effort: a failed look leaves the next poll to try again for pids not yet attempted */
      } finally {
        polling = false
      }
    },
    stop() {
      stopped = true
      for (const pid of recorded) {
        try {
          deps.registry.recordExited(deps.name, pid)
        } catch {
          /* best effort */
        }
      }
      recorded.clear()
    }
  }
}
