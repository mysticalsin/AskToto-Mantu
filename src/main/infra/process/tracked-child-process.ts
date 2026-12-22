/**
 * `spawn` for one-shot CLI children, remembering the ones still running. The OS does not end them with the app
 * everywhere (never on macOS; on Windows a `.cmd` shim leaves its grandchild), so quit signals them.
 */
import { type ChildProcess, execFile, spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import { childEnv } from '../../child-env'
import { system32Path } from '../../windows-system-root'

export { execFile }

const running = new Set<ChildProcess>()

export function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = nodeSpawn(command, args, options)
  if (child?.once) {
    running.add(child)
    const done = (): void => void running.delete(child)
    child.once('exit', done)
    child.once('error', done)
  }
  return child
}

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
