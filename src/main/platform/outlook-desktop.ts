import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { withoutVerbatimPrefix } from '../lifecycle/profile-path'

/**
 * Open an unsent .eml as a compose window in desktop Outlook (macOS only). Resolves false when
 * Outlook is not installed, the platform is not macOS, or the open fails, so callers can fall back.
 */
export function openEmlInDesktopOutlook(emlPath: string): Promise<boolean> {
  if (process.platform !== 'darwin' || !existsSync('/Applications/Microsoft Outlook.app')) {
    return Promise.resolve(false)
  }
  const clean = withoutVerbatimPrefix(emlPath)
  return new Promise((resolve) => {
    execFile('open', ['-a', 'Microsoft Outlook', clean], { timeout: 5_000 }, (err) => {
      resolve(!err)
    })
  })
}
