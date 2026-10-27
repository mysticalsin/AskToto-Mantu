import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process'

/**
 * The one production spawn for custom-MCP stdio servers: no shell, hidden window, argument array. A process group on
 * posix so the tree kill reaches descendants. A `.cmd` shim runs as `cmd.exe` with the command line cmdShimSpawn
 * already quoted, so libuv must not re-quote it (windowsVerbatimArguments).
 */
export const spawnStdio = (command: string, args: readonly string[], options: SpawnOptions): ChildProcess =>
  spawn(command, [...args], {
    ...options,
    detached: process.platform !== 'win32',
    windowsVerbatimArguments: process.platform === 'win32' && /(^|[\\/])cmd(\.exe)?$/i.test(command)
  })
