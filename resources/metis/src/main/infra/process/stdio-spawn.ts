import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process'

/**
 * The one production spawn for custom-MCP stdio servers: no shell, hidden window, argument array. A process group on
 * posix so the tree kill reaches descendants. A `.cmd` shim runs as `cmd.exe` with the command line cmdShimSpawn
 * already quoted, so libuv must not re-quote it (windowsVerbatimArguments).
 */
export const spawnStdio = (command: string, args: readonly string[], options: SpawnOptions): ChildProcess =>
  spawn(command, [...args], {
    ...options,
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
    // Only the caller's explicit flag (from cmdShimSpawn) can switch quoting off; a pinned cmd.exe is not a shim.
    windowsVerbatimArguments: process.platform === 'win32' && options.windowsVerbatimArguments === true
  })
