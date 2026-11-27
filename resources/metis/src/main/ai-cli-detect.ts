/**
 * ai-cli-detect.ts: the read-only sweep behind the one Connect CLI card. For each tool in AI_CLI_TOOLS it asks
 * whether it is installed and whether it is signed in, using only zero-token checks (the status command each CLI
 * ships, or its login file existing; see checkCliSession). It never installs, signs in or sends a prompt.
 * Cursor agent, Dust CLI and Grok CLI are found but not asked: none has a reliable one-shot Ask adapter (Cursor agent's
 * status is read, Dust's session is a boolean). Connecting marks every signed-in tool connected and picks the best one
 * unless the choice already stands.
 */
import { AI_CLI_TOOLS, classifyStatusLogin, isUsableAiCli, pickBestAiCli, type AiCliFound } from '@shared/ai-clis'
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

export async function detectAiClis(deps: DetectDeps): Promise<AiCliFound[]> {
  const found = await Promise.all(
    AI_CLI_TOOLS.map(async (t): Promise<AiCliFound> => {
      const base = { key: t.key, label: t.label, askProvider: t.askProvider, installHow: t.installHow }
      try {
        if (!t.askProvider) {
          const installed = !!(await deps.resolveBin(t.bin))
          if (!installed || !t.statusArgs || !deps.runStatus) return { ...base, installed, signedIn: null }
          const out = await deps.runStatus(t.bin, t.statusArgs).catch(() => ({ stdout: '', stderr: '' }))
          const stdout = scrubCliStatusText(String(out.stdout ?? ''))
          const stderr = scrubCliStatusText(String(out.stderr ?? ''))
          return { ...base, installed, signedIn: classifyStatusLogin(stdout, stderr) }
        }
        const verdict = await deps.probe(t.askProvider)
        if (verdict === 'missing') return { ...base, installed: false, signedIn: false }
        if (verdict === 'signed-out') return { ...base, installed: true, signedIn: false }
        return { ...base, installed: true, signedIn: verdict === 'unknown' ? null : true }
      } catch {
        return { ...base, installed: false, signedIn: null }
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
  const cliConnected = { ...s.cliConnected }
  for (const f of usable) cliConnected[f.askProvider as CliProviderId] = true
  const kept = s.lastClickedCli && usable.some((f) => f.askProvider === s.lastClickedCli) ? s.lastClickedCli : null
  const selected = kept ?? pickBestAiCli(found, allowed)?.askProvider ?? null
  const patch: Partial<ConnectState> = {}
  if (usable.some((f) => !s.cliConnected[f.askProvider as CliProviderId])) patch.cliConnected = cliConnected
  if (selected && selected !== s.lastClickedCli) patch.lastClickedCli = selected
  const providerIsLiveCli = isCliProviderId(s.provider) && cliConnected[s.provider] === true
  if (selected && !providerIsLiveCli) patch.provider = selected
  if (Object.keys(patch).length > 0) deps.write(patch)
  return { found, selected }
}
