/**
 * cli-connect.ts: zero-token corrections for the one Connect CLI sweep.
 * Cursor sign-in is a status line, else file existence. The file is never opened.
 * Gemini's login file is not a usable sign-in while its adapter lockdown is off.
 * Dust is a boolean. Status text is scrubbed before it can reach a log line.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AiCliFound } from '@shared/ai-clis'
import { GEMINI_CLI_LOCKDOWN_RECORDED } from '@shared/cli-extra-providers'

/** Drops emails, org ids and tokens. Leaves login words ("loggedIn", "Logged in") in place. */
export function scrubCliStatusText(raw: string): string {
  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
  const token = /\b(?:sk-[A-Za-z0-9_-]+|org_[A-Za-z0-9]+|acct-[A-Za-z0-9]+)\b/g
  const named =
    /"(?:email|orgId|accountUuid|account_uuid|organizationId|userId|access_token|refresh_token|token)"\s*:\s*"[^"]*"/gi
  const stripped = raw.replace(named, (match) => {
    const key = match.slice(1, match.indexOf('"', 1))
    return `"${key}":"[redacted]"`
  })
  return stripped.replace(email, '[redacted]').replace(token, '[redacted]')
}

/** A forced local keystore refuses Dust without reading. Any other failure is simply not signed in. */
export async function dustDetectSignedIn(forced: boolean, reader: () => Promise<boolean>): Promise<boolean> {
  if (forced) return false
  try {
    return (await reader()) === true
  } catch {
    return false
  }
}

export interface CliCorrectDeps {
  resolveBin: (bin: string) => Promise<string | null>
  /** Existence only. The path is never opened and its contents are never returned. */
  loginFile: (path: string) => Promise<boolean>
  dustSignedIn: () => Promise<boolean>
}

function accountHome(): string {
  try {
    const home = homedir()
    if (!home || /[\0\r\n]/.test(home)) return ''
    return home
  } catch {
    return ''
  }
}

async function binOrNull(resolveBin: CliCorrectDeps['resolveBin'], bin: string): Promise<string | null> {
  try {
    const found = await resolveBin(bin)
    if (typeof found !== 'string') return null
    const trimmed = found.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

async function fileSignedIn(loginFile: CliCorrectDeps['loginFile'], path: string): Promise<boolean> {
  if (!path) return false
  try {
    return (await loginFile(path)) === true
  } catch {
    return false
  }
}

async function correctGemini(row: AiCliFound, deps: CliCorrectDeps, home: string): Promise<AiCliFound> {
  const bin = await binOrNull(deps.resolveBin, 'gemini')
  if (!bin) return { ...row, installed: false, signedIn: false, version: null }
  const path = home ? join(home, '.gemini', 'oauth_creds.json') : ''
  const file = await fileSignedIn(deps.loginFile, path)
  if (!file) return { ...row, installed: true, signedIn: false }
  // The adapter is unregistered until the lockdown check is recorded. A login file is not a usable sign-in.
  if (!GEMINI_CLI_LOCKDOWN_RECORDED) return { ...row, installed: true, signedIn: null }
  return { ...row, installed: true, signedIn: true }
}

async function correctCursor(row: AiCliFound, deps: CliCorrectDeps, home: string): Promise<AiCliFound> {
  const bin = await binOrNull(deps.resolveBin, 'cursor-agent')
  if (!bin) return { ...row, installed: false, signedIn: false, version: null }
  if (row.signedIn === true || row.signedIn === false) return { ...row, installed: true }
  const path = home ? join(home, '.cursor', 'auth.json') : ''
  return { ...row, installed: true, signedIn: await fileSignedIn(deps.loginFile, path) }
}

async function correctDust(row: AiCliFound, deps: CliCorrectDeps): Promise<AiCliFound> {
  const bin = await binOrNull(deps.resolveBin, 'dust')
  if (!bin) return { ...row, installed: false, signedIn: false, version: null }
  let signedIn = false
  try {
    signedIn = (await deps.dustSignedIn()) === true
  } catch {
    signedIn = false
  }
  return { ...row, installed: true, signedIn }
}

/** Re-checks Gemini, Cursor and Dust. Other rows stay as the status probe reported them. */
export async function correctCliDetect(found: readonly AiCliFound[], deps: CliCorrectDeps): Promise<AiCliFound[]> {
  const home = accountHome()
  const out: AiCliFound[] = []
  for (const row of found) {
    if (row.key === 'gemini-cli') out.push(await correctGemini(row, deps, home))
    else if (row.key === 'cursor-cli') out.push(await correctCursor(row, deps, home))
    else if (row.key === 'dust-cli') out.push(await correctDust(row, deps))
    else out.push(row)
  }
  return out
}
