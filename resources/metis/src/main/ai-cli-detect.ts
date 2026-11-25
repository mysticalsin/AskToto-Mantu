/**
 * ai-cli-detect.ts: the read-only sweep behind the "Connect your AI" card. For each tool in AI_CLI_TOOLS it asks
 * whether it is installed and whether it is signed in, using only zero-token checks (the status command each CLI
 * ships, or its login file existing; see checkCliSession). It never installs, signs in or sends a prompt.
 * Dust CLI and Grok CLI are found but not asked: Dust's status needs a terminal and neither has a one-shot Ask
 * adapter. Connecting marks every signed-in tool connected and picks the best one unless the choice already stands.
 */
import { AI_CLI_TOOLS, isUsableAiCli, pickBestAiCli, type AiCliFound } from '@shared/ai-clis'
import { isCliProviderId, type CliProviderId } from '@shared/ask-routing'
import type { CliSessionVerdict } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'

export interface DetectDeps {
  resolveBin: (bin: string) => Promise<string | null>
  probe: (id: CliProviderId) => Promise<CliSessionVerdict>
}

export async function detectAiClis(deps: DetectDeps): Promise<AiCliFound[]> {
  return await Promise.all(
    AI_CLI_TOOLS.map(async (t): Promise<AiCliFound> => {
      const base = { key: t.key, label: t.label, askProvider: t.askProvider, installHow: t.installHow }
      try {
        if (!t.askProvider) return { ...base, installed: !!(await deps.resolveBin(t.bin)), signedIn: null }
        const verdict = await deps.probe(t.askProvider)
        if (verdict === 'missing') return { ...base, installed: false, signedIn: false }
        if (verdict === 'signed-out') return { ...base, installed: true, signedIn: false }
        return { ...base, installed: true, signedIn: verdict === 'unknown' ? null : true }
      } catch {
        return { ...base, installed: false, signedIn: null }
      }
    })
  )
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
