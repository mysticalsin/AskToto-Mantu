/**
 * win-ax-helper.ts (G24): the typed gateway to resources/win-ax/metis-win-ax.ps1, the Windows twin of the macOS
 * `ax-focus-snapshot` / `ax-insert` helper (mac-ax-helper.ts). Same JSON shapes, same parsers, same client interface.
 *
 * Why a PowerShell script and not a binary: UI Automation is available to Windows PowerShell 5.1
 * (System.Windows.Automation) and SendInput is one P/Invoke. The app's small compiled Windows program
 * (native/win-helper) answers read-only questions; insertion stays here on purpose, with its rules about password
 * fields and the clipboard.
 *
 * The helper is persistent (win-ax-server.ts): `serve` compiles once and answers request lines, so release-to-text no
 * longer pays a PowerShell start and a compile per step. The one-shot words stay in the script as the reference path.
 * It is ended while a meeting runs, to give its memory back.
 *
 * Launch contract: the pinned absolute System32 powershell.exe (never a bare name, see win-security.ts), `-File` with
 * the shipped script and exactly one argv word. The dictated text and every other parameter are written to STDIN
 * (a command line is readable by any local process). Anything missing, slow or malformed degrades to null, which the
 * adapter reads as "unsupported" before a write and "uncertain" after one.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AxHelperClient } from './mac-ax-helper'
import { WINDOWS_POWERSHELL } from './win-security'
import { createWinAxServer } from './win-ax-server'

/** Windows PowerShell start, Add-Type and one UI Automation walk; a cold machine needs seconds. */
export const WIN_AX_SNAPSHOT_TIMEOUT_MS = 10_000
/** Modifier wait (1.5 s) + chunked send + a 0.6 s readback, plus start-up and slack. */
export const WIN_AX_INSERT_TIMEOUT_MS = 20_000

export const WIN_AX_SCRIPT_RELATIVE = join('win-ax', 'metis-win-ax.ps1')

export interface WinAxLocator {
  platform?: NodeJS.Platform
  resourcesPath?: string
  exists?: (path: string) => boolean
}

/** The shipped script's absolute path, or null off Windows or when the packaged resource is missing. */
export function winAxScriptPath(locator: WinAxLocator = {}): string | null {
  if ((locator.platform ?? process.platform) !== 'win32') return null
  const resourcesPath = locator.resourcesPath ?? process.resourcesPath ?? ''
  if (!resourcesPath) return null
  const script = join(resourcesPath, WIN_AX_SCRIPT_RELATIVE)
  return (locator.exists ?? existsSync)(script) ? script : null
}

export function winAxHelperPresent(locator: WinAxLocator = {}): boolean {
  return winAxScriptPath(locator) !== null
}

function spawnSpec(command: 'ax-focus-snapshot' | 'ax-insert' | 'serve', locator: WinAxLocator = {}) {
  const script = winAxScriptPath(locator)
  if (script === null) return null
  return {
    command: WINDOWS_POWERSHELL,
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, command]
  }
}

export const winAxFocusSnapshotSpawnSpec = (locator?: WinAxLocator) => spawnSpec('ax-focus-snapshot', locator)
/** The text is never part of this spec: it goes to stdin (see axInsertRequestBody). */
export const winAxInsertSpawnSpec = (locator?: WinAxLocator) => spawnSpec('ax-insert', locator)

/** The long-lived form: one argv word, every request line and the dictated text on stdin. */
export const winAxServeSpawnSpec = (locator?: WinAxLocator) => spawnSpec('serve', locator)

const winAxServer = createWinAxServer({
  spec: () => winAxServeSpawnSpec(),
  snapshotTimeoutMs: WIN_AX_SNAPSHOT_TIMEOUT_MS,
  insertTimeoutMs: WIN_AX_INSERT_TIMEOUT_MS
})

export const winAxHelperClient: AxHelperClient = { snapshot: winAxServer.snapshot, insert: winAxServer.insert }

/** Starts the persistent helper with the dictation watcher, so the compile is paid before the first dictation. */
export const warmWinAxHelper = (): void => void winAxServer.warm().catch(() => undefined)
/** Ends the persistent helper with its owner (also ends on its own when Metis exits: stdin closes). */
export const stopWinAxHelper = (): void => winAxServer.stop()
/** Ends it after the requests already queued, for a meeting. */
export const releaseWinAxHelper = (): void => winAxServer.release()
