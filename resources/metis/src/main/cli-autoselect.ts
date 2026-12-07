/**
 * cli-autoselect.ts: make Ask work out of the box from the user's own CLI login.
 *
 * At first run, at every app start and when Settings > AI opens, probe the installed CLIs READ-ONLY (a version and a
 * zero-token status command through `checkCliSession`; never an install, a login or a billed turn) and connect the
 * ones that are signed in. The first usable one (Claude Code, then Codex) becomes the Ask source. Everything OS-facing
 * is injected, so the rules run in tests against fake CLI binaries.
 *
 * Two rules keep it from fighting the user:
 *  - A CLI is auto-connected ONCE per sign-in (`offered`). A later Disconnect or a switch stays as the user left it.
 *    A signed-out or missing verdict forgets the offer, so signing in again later offers it again.
 *  - A choice the user already made is kept: the Ask source only moves when none of the connected CLIs is selected.
 */
import { isUsableVerdict, pickAutoCli, CLI_AUTO_ORDER } from '@shared/cli-autoselect'
import { isCliProviderId, type CliProviderId } from '@shared/ask-routing'
import type { CliSessionVerdict } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'

export interface AutoSelectState {
  cliConnected: Record<string, boolean>
  lastClickedCli: CliProviderId | null
  provider: ProviderId
}

export interface OfferedStore {
  has(id: CliProviderId): Promise<boolean>
  add(id: CliProviderId): Promise<void>
  delete(id: CliProviderId): Promise<void>
}

export interface AutoSelectDeps {
  /** Read-only session probe (checkCliSession in production). */
  probe: (id: CliProviderId) => Promise<CliSessionVerdict>
  read: () => AutoSelectState
  write: (patch: Partial<AutoSelectState>) => void
  offered: OfferedStore
  /** The organisation allowlist, null when unrestricted. A CLI it excludes is never auto-connected. */
  allowed: () => string[] | null
}

export interface AutoSelectResult {
  /** The CLI now first for Ask, or null when no CLI login is usable. */
  selected: CliProviderId | null
  /** True when settings were written. */
  changed: boolean
  verdicts: Partial<Record<CliProviderId, CliSessionVerdict>>
}

export async function autoSelectCli(deps: AutoSelectDeps): Promise<AutoSelectResult> {
  const verdicts: Partial<Record<CliProviderId, CliSessionVerdict>> = {}
  for (const id of CLI_AUTO_ORDER) {
    const allowed = deps.allowed()
    if (allowed && !allowed.includes(id)) continue
    try {
      verdicts[id] = await deps.probe(id)
    } catch {
      verdicts[id] = 'unknown' // an unreadable probe is no evidence either way
    }
  }
  for (const id of CLI_AUTO_ORDER) {
    const v = verdicts[id]
    if (v === 'signed-out' || v === 'missing') await deps.offered.delete(id)
  }

  const s = deps.read()
  const cliConnected = { ...s.cliConnected }
  let newlyConnected = false
  for (const id of CLI_AUTO_ORDER) {
    if (!isUsableVerdict(verdicts[id]) || (await deps.offered.has(id))) continue
    await deps.offered.add(id)
    if (!cliConnected[id]) {
      cliConnected[id] = true
      newlyConnected = true
    }
  }

  const usable = CLI_AUTO_ORDER.filter((id) => isUsableVerdict(verdicts[id]) && cliConnected[id])
  const current = s.lastClickedCli && cliConnected[s.lastClickedCli] ? s.lastClickedCli : null
  const selected = current ?? pickAutoCli(Object.fromEntries(usable.map((id) => [id, verdicts[id]])))
  const patch: Partial<AutoSelectState> = {}
  if (newlyConnected) patch.cliConnected = cliConnected
  if (selected && selected !== s.lastClickedCli) patch.lastClickedCli = selected
  // The Ask source shown in Settings follows the CLI when the active provider is not already a connected CLI.
  const providerIsCli = isCliProviderId(s.provider)
  const providerIsLiveCli = providerIsCli && cliConnected[s.provider] === true
  if (selected && !providerIsLiveCli && (newlyConnected || providerIsCli)) patch.provider = selected
  const changed = Object.keys(patch).length > 0
  if (changed) deps.write(patch)
  return { selected: selected ?? null, changed, verdicts }
}
