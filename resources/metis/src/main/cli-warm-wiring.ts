/**
 * Warm claude-cli gate. Boot only watches ownership. An ask starts the child through WarmCli.tryAsk
 * when the user is signed in. METIS_PERF_LAZY_WARM_OFF=1 restores the boot spawn via demandWarmCli.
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

function gateAllowsWarm(): boolean {
  try {
    return realWarmGate.eligible()
  } catch {
    return false
  }
}

/** Start the warm child only when the ask feature needs it and the signed-in gate allows it. */
export function demandWarmCli(): void {
  watchOwnership()
  if (!gateAllowsWarm()) {
    warmCli.stop()
    return
  }
  warmCli.prewarm(PROVIDERS['claude-cli'].fastModel)
}

cliWarmHooks.onPrewarm = () => {
  watchOwnership()
  // Old path: spawn at boot whenever the CLI is connected. Exact `1` only.
  if (process.env.METIS_PERF_LAZY_WARM_OFF === '1') demandWarmCli()
}
