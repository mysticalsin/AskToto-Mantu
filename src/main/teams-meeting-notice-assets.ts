import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TEAMS_NOTICE_LOGO_FILE = 'teams-notice-logo.png'
// A Listen up to 10 minutes before the invite's start still belongs to that meeting.
export const EARLY_START_MS = 10 * 60_000
// The house bound for one outbound Graph exchange (see graph-transcript.ts's CHAIN_TIMEOUT_MS).
export const CHAIN_TIMEOUT_MS = 15_000

/** Packaged apps read the logo from resourcesPath; dev and tests read build/ beside the bundle. */
export function teamsNoticeLogoPaths(resourcesPath: string | undefined, moduleDir: string): string[] {
  const dev = join(moduleDir, '..', '..', 'build', TEAMS_NOTICE_LOGO_FILE)
  if (!resourcesPath) return [dev]
  return [join(resourcesPath, TEAMS_NOTICE_LOGO_FILE), dev]
}

function noticeModuleDir(): string {
  if (typeof __dirname === 'string' && __dirname) return __dirname
  return dirname(fileURLToPath(import.meta.url))
}

function isEnoent(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  return (error as { code?: unknown }).code === 'ENOENT'
}

export async function readTeamsNoticeLogo(): Promise<Buffer> {
  const fromHere = fileURLToPath(new URL(`../../build/${TEAMS_NOTICE_LOGO_FILE}`, import.meta.url))
  const paths = [...teamsNoticeLogoPaths(process.resourcesPath, noticeModuleDir()), fromHere]
  let missing: unknown
  for (const path of paths) {
    try {
      return await readFile(path)
    } catch (error) {
      if (!isEnoent(error)) throw error
      missing = error
    }
  }
  throw missing instanceof Error ? missing : new Error('Teams notice logo is missing')
}

/** A 4xx other than 401/403 means the logo message was rejected; the plain sentence can still be posted. */
export function teamsNoticeTextFallback(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 403
}
