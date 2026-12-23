/**
 * `spawn` and `execFile` for one-shot CLI children, remembering the ones still running. The OS does not end them
 * with the app everywhere (never on macOS; on Windows a `.cmd` shim leaves its grandchild), so quit signals them.
 */
import { type ChildProcess, execFile as nodeExecFile, spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import { promisify } from 'node:util'
import { childEnv } from '../../child-env'
import { system32Path } from '../../windows-system-root'

/** A global npm install is left to finish: killing it part way can leave a broken CLI behind. */
export { spawn as spawnUntracked } from 'node:child_process'

const running = new Set<ChildProcess>()

/** `taskkill` is our own tree kill in progress: stopping it would leave the tree it is stopping. */
function track(child: ChildProcess | undefined, command: unknown): void {
  if (!child?.once || /taskkill(\.exe)?$/i.test(String(command))) return
  running.add(child)
  const done = (): void => void running.delete(child)
  child.once('exit', done)
  child.once('error', done)
}

export function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = nodeSpawn(command, args, options)
  track(child, command)
  return child
}

export const execFile = ((...args: unknown[]) => {
  const child = (nodeExecFile as (...a: unknown[]) => ChildProcess)(...args)
  track(child, args[0])
  return child
}) as typeof nodeExecFile

// `promisify(execFile)` resolves to `{ stdout, stderr }` only through Node's own hook, which also exposes the child.
Object.defineProperty(execFile, promisify.custom, {
  value: (...args: unknown[]) => {
    const result = (promisify(nodeExecFile) as (...a: unknown[]) => Promise<unknown> & { child?: ChildProcess })(
      ...args
    )
    track(result.child, args[0])
    return result
  }
})

/** Signals every child still running and does not wait. Safe to call again. */
export function stopTrackedChildren(): void {
  for (const child of running) {
    if (process.platform === 'win32' && child.pid) {
      // Detached so the tree walk outlives this process; `taskkill /T` also ends a shim's grandchild.
      nodeSpawn(system32Path('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], {
        env: childEnv(),
        windowsHide: true,
        detached: true,
        stdio: 'ignore'
      })
        .on('error', () => undefined)
        .unref()
    } else child.kill()
  }
  running.clear()
}
