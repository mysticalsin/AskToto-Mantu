import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { createDescendantPoller, type DescendantPoller } from '../../infra/process/descendant-poller'
import {
  createDescendantTracker,
  listProductionLinks,
  productionDescendantAdapters,
  type DescendantAdapters
} from '../../infra/process/descendant-tracker'
import { activeSidecarRegistry, type SidecarRegistry } from '../../infra/process/registry'
import { spawnStdio } from '../../infra/process/stdio-spawn'
import { scheduleStdioDescendantTick } from '../../infra/scheduler/stdio-descendant-poll'

export const STDIO_SIDECAR_NAME = 'custom-mcp-stdio'

export interface RegisteredStdioSpawnDeps {
  registry?: () => SidecarRegistry | null
  spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess
  adapters?: DescendantAdapters
  /** The shared poll; the default is one process-wide poller on the production listing. */
  poller?: DescendantPoller
}

/**
 * The production stdio spawn, registered like the other sidecars: the child is recorded with its verified identity,
 * its descendants are recorded while it runs, and an orderly exit closes the records. If the app is hard-killed the
 * boot reaper (reaper.ts) kills whatever is still alive from those records.
 */
let sharedPoller: DescendantPoller | null = null
const productionPoller = (): DescendantPoller =>
  (sharedPoller ??= createDescendantPoller({ listLinks: listProductionLinks, schedule: scheduleStdioDescendantTick }))

export function createRegisteredStdioSpawn(deps: RegisteredStdioSpawnDeps = {}) {
  const spawn = deps.spawn ?? spawnStdio
  const registryOf = deps.registry ?? activeSidecarRegistry
  return (command: string, args: readonly string[], options: SpawnOptions): ChildProcess => {
    const child = spawn(command, args, options)
    const registry = registryOf()
    const pid = child.pid
    if (!registry || typeof pid !== 'number') return child
    const record = registry.recordSpawned(STDIO_SIDECAR_NAME, child, command, args).catch(() => undefined)
    const tracker = createDescendantTracker({
      registry,
      name: `${STDIO_SIDECAR_NAME}-descendant`,
      rootPid: pid,
      adapters: deps.adapters ?? productionDescendantAdapters
    })
    const stopPoll = (deps.poller ?? productionPoller()).add(tracker)
    child.once('exit', () => {
      stopPoll()
      tracker.stop()
      void record.then(() => {
        try {
          registry.recordExited(STDIO_SIDECAR_NAME, pid)
        } catch {
          /* best effort */
        }
      })
    })
    return child
  }
}
