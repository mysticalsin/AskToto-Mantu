/**
 * ai-cli-detect.ts: the read-only sweep behind the one Connect CLI card. For each tool in AI_CLI_TOOLS it asks
 * whether it is installed and whether it is signed in, using only zero-token checks (the status command each CLI
 * ships, or its login file existing; see checkCliSession). It never installs, signs in or sends a prompt.
 * Cursor agent, Dust CLI and Grok CLI are found but not asked: none has a reliable one-shot Ask adapter (Cursor agent's
 * status is read, Dust's session is a boolean). Connecting marks every signed-in tool connected and picks the best one
 * unless the choice already stands.
 */
import {
  AI_CLI_TOOLS,
  classifyStatusLogin,
  cliVersionLabel,
  isUsableAiCli,
  mergeCliConnected,
  pickBestAiCli,
  type AiCliFound
} from '@shared/ai-clis'
import { isCliProviderId, type CliProviderId } from '@shared/ask-routing'
import type { CliSessionVerdict } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { correctCliDetect, scrubCliStatusText, type CliCorrectDeps } from './cli-connect'

export interface DetectDeps {
  resolveBin: (bin: string) => Promise<string | null>
  probe: (id: CliProviderId) => Promise<CliSessionVerdict>
  /** Runs a detect-only tool's zero-token status command (see AiCliTool.statusArgs). */
  runStatus?: (bin: string, args: string[]) => Promise<{ stdout: string; stderr: string }>
  /** Existence check for Gemini and Cursor login files. Omitted in unit sweeps that stub the probe. */
  loginFile?: CliCorrectDeps['loginFile']
  dustSignedIn?: CliCorrectDeps['dustSignedIn']
}

const VERSION_PROBE_MS = 2_000

/** --version only. A hang or a throw becomes null so the rest of the sweep still finishes. */
async function readCliVersion(bin: string, runStatus: NonNullable<DetectDeps['runStatus']>): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = runStatus(bin, ['--version']).catch(() => ({ stdout: '', stderr: '' }))
    const out = await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), VERSION_PROBE_MS)
      })
    ])
    if (!out) return null
    return cliVersionLabel(`${out.stdout}\n${out.stderr}`)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function withVersion(row: AiCliFound, bin: string, deps: DetectDeps): Promise<AiCliFound> {
  if (!row.installed || !deps.runStatus) return { ...row, version: null }
  const version = await readCliVersion(bin, deps.runStatus)
  return { ...row, version }
}

export async function detectAiClis(deps: DetectDeps): Promise<AiCliFound[]> {
  const found = await Promise.all(
    AI_CLI_TOOLS.map(async (t): Promise<AiCliFound> => {
      const base = { key: t.key, label: t.label, askProvider: t.askProvider, installHow: t.installHow }
      try {
        if (!t.askProvider) {
          const installed = !!(await deps.resolveBin(t.bin))
          if (!installed || !t.statusArgs || !deps.runStatus) {
            return withVersion({ ...base, installed, signedIn: null }, t.bin, deps)
          }
          const out = await deps.runStatus(t.bin, t.statusArgs).catch(() => ({ stdout: '', stderr: '' }))
          const stdout = scrubCliStatusText(String(out.stdout ?? ''))
          const stderr = scrubCliStatusText(String(out.stderr ?? ''))
          return withVersion({ ...base, installed, signedIn: classifyStatusLogin(stdout, stderr) }, t.bin, deps)
        }
        const verdict = await deps.probe(t.askProvider)
        if (verdict === 'missing') return { ...base, installed: false, signedIn: false, version: null }
        if (verdict === 'signed-out') return withVersion({ ...base, installed: true, signedIn: false }, t.bin, deps)
        const signedIn = verdict === 'unknown' ? null : true
        return withVersion({ ...base, installed: true, signedIn }, t.bin, deps)
      } catch {
        return { ...base, installed: false, signedIn: null, version: null }
      }
    })
  )
  if (!deps.loginFile || !deps.dustSignedIn) return found
  return correctCliDetect(found, {
    resolveBin: deps.resolveBin,
    loginFile: deps.loginFile,
    dustSignedIn: deps.dustSignedIn
  })
}

export interface ConnectState {
  cliConnected: Record<string, boolean>
  lastClickedCli: CliProviderId | null
  provider: ProviderId
}

export interface ConnectDeps {
  detect: () => Promise<AiCliFound[]>
  read: () => ConnectState
  write: (patch: Partial<ConnectState>) => void
  /** The organisation allowlist, null when unrestricted. */
  allowed: () => string[] | null
}

export interface ConnectResult {
  found: AiCliFound[]
  selected: CliProviderId | null
}

export async function connectAiClis(deps: ConnectDeps): Promise<ConnectResult> {
  const found = await deps.detect()
  const allowed = deps.allowed()
  const usable = found.filter((f) => isUsableAiCli(f, allowed))
  const s = deps.read()
  const turnedOn: Record<string, boolean> = {}
  for (const f of usable) {
    const id = f.askProvider as CliProviderId
    if (s.cliConnected[id] !== true) turnedOn[id] = true
  }
  const connected = mergeCliConnected(s.cliConnected, turnedOn)
  const kept = s.lastClickedCli && usable.some((f) => f.askProvider === s.lastClickedCli) ? s.lastClickedCli : null
  const selected = kept ?? pickBestAiCli(found, allowed)?.askProvider ?? null
  const patch: Partial<ConnectState> = {}
  if (Object.keys(turnedOn).length > 0) patch.cliConnected = turnedOn
  if (selected && selected !== s.lastClickedCli) patch.lastClickedCli = selected
  const providerIsLiveCli = isCliProviderId(s.provider) && connected[s.provider] === true
  if (selected && !providerIsLiveCli) patch.provider = selected
  if (Object.keys(patch).length > 0) deps.write(patch)
  return { found, selected }
}
