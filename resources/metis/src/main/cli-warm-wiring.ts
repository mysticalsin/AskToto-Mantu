/**
 * The real gate and the process-wide instance of the warm claude-cli session (see cli-warm.ts for the rules).
 * Imported by the CLI ask path; importing it also lets cli.ts's boot warm-up start the session.
 */
import { app } from 'electron'
import { authSessionGeneration, requireAuth, subscribeSpeechAuthLeaseInvalidation } from './auth'
import { cliWarmHooks } from './cli-lean'
import { WarmCli, type WarmGate } from './cli-warm'
import { PROVIDERS } from '@shared/providers'
import { unhealthyProviders } from './llm/provider-health'
import { memoryAccess, onMemoryPartitionChange } from './memory-partition/memory-access'
import { getSettings } from './store'

export const realWarmGate: WarmGate = {
  eligible: () =>
    getSettings().cliConnected['claude-cli'] === true &&
    requireAuth() &&
    !unhealthyProviders().some((u) => u.provider === 'claude-cli'),
  generation: () => {
    const m = memoryAccess()
    return `${authSessionGeneration()}|${m.status === 'ok' ? m.partitionId : m.status}`
  }
}

export const warmCli = new WarmCli({ gate: realWarmGate })

let watching = false
/** Sign-out, an owner change and quit end the child at once (the gate also re-checks them on every ask). */
function watchOwnership(): void {
  if (watching) return
  watching = true
  try {
    subscribeSpeechAuthLeaseInvalidation(() => warmCli.stop())
    onMemoryPartitionChange(() => warmCli.stop())
    app?.once?.('will-quit', () => warmCli.stop())
  } catch {
    /* the per-ask gate still holds without the watchers */
  }
}

cliWarmHooks.onPrewarm = () => {
  watchOwnership()
  warmCli.prewarm(PROVIDERS['claude-cli'].fastModel)
}
