import { spawn, type ChildProcess } from 'node:child_process'
import { OPEN_PATH_UNANSWERED, OPEN_PATH_WAIT_MS, openPathWithDeadline } from './open-path-deadline'

/** The slice of a launched opener the wait needs. xdg-open exits when the folder app has been started. */
export interface LinuxPathChild {
  on(event: 'exit', listener: (code: number | null) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  kill?: () => void
}

export type LinuxPathSpawn = (command: string, args: string[]) => LinuxPathChild

/**
 * shell.openPath on Linux stays pending until the folder app exits, so a folder that did open is reported
 * as a failure once the deadline passes. xdg-open itself exits as soon as it has handed the path off.
 */
export function openLinuxPath(
  filePath: string,
  spawnOpener: LinuxPathSpawn = spawnXdgOpen,
  waitMs = OPEN_PATH_WAIT_MS
): Promise<string> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    let child: LinuxPathChild | null = null
    const timer = setTimeout(() => {
      try {
        child?.kill?.()
      } catch {
        /* already gone */
      }
      finish(OPEN_PATH_UNANSWERED)
    }, waitMs)
    try {
      child = spawnOpener('xdg-open', [filePath])
    } catch {
      finish(OPEN_PATH_UNANSWERED)
      return
    }
    child.on('error', () => finish(OPEN_PATH_UNANSWERED))
    child.on('exit', (code) => finish(code === 0 ? '' : OPEN_PATH_UNANSWERED))
  })
}

function spawnXdgOpen(command: string, args: string[]): ChildProcess {
  return spawn(command, args, { stdio: 'ignore' })
}

/** Folders and files the person asked to see. Linux uses xdg-open. Other desktops use the system opener. */
export function openUserPath(filePath: string, shellOpen: (path: string) => Promise<string>): Promise<string> {
  if (process.platform === 'linux') return openLinuxPath(filePath)
  return openPathWithDeadline(shellOpen, filePath)
}
