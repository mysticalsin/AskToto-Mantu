import { win32 } from 'node:path'

/**
 * A Windows copy under Program Files came from the per-machine MSI: the per-user installer refuses that folder
 * (build/nsis-per-user-install-dir.nsh). IT ships those versions, and the per-user updater would only add a second
 * copy beside it.
 */
export function isPerMachineInstall(
  exe: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== 'win32') return false
  const path = win32.normalize(exe).toLowerCase()
  return [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432].some(
    (root) => !!root && path.startsWith(`${win32.normalize(root).toLowerCase()}\\`)
  )
}
