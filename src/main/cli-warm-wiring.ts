/**
 * Warm claude-cli gate. Boot only watches ownership. An ask starts the child through WarmCli.tryAsk
 * when the user is signed in. METIS_PERF_LAZY_WARM_OFF=1 restores the boot spawn via demandWarmCli.
 */
import { app } from 'electron'
import { cpus, totalmem } from 'node:os'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'
import { authSessionGeneration, requireAuth, subscribeSpeechAuthLeaseInvalidation } from './auth'
import { cliWarmHooks } from './cli-lean'
import { WarmCli, type WarmGate } from './cli-warm'
import { PROVIDERS } from '@shared/providers'
import { unhealthyProviders } from './llm/provider-health'
import { memoryAccess, onMemoryPartitionChange } from './memory-partition/memory-access'
import { onChildProxyChange } from './net/child-proxy'
import { getSettings } from './store'

const signedInAndConnected = (): boolean => getSettings().cliConnected['claude-cli'] === true && requireAuth()
const parked = (): boolean => unhealthyProviders().some((u) => u.provider === 'claude-cli')

export const realWarmGate: WarmGate = {
  eligible: () => signedInAndConnected() && !parked(),
  paused: () => signedInAndConnected() && parked(),
  generation: () => {
    const m = memoryAccess()
    return `${authSessionGeneration()}|${m.status === 'ok' ? m.partitionId : m.status}`
  }
}

function weakPc(): boolean {
  try {
    const { tier } = computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform)
    return tier === 'ultra-low-end' || tier === 'low-end'
  } catch {
    return false
  }
}

export const warmCli = new WarmCli({ gate: realWarmGate, weakPc: weakPc() })

/**
 * The speech lease is also retired when it merely ages out (60 s) or an unrelated setting changes, so only a real
 * sign-out or account change stops the asks. Auth notifies before it swaps the session: look once it has.
 */
function stopIfOwnerChanged(): void {
  const before = realWarmGate.generation()
  queueMicrotask(() => {
    let same = false
    try {
      same = realWarmGate.generation() === before && requireAuth()
    } catch {
      /* unreadable: stop, as for a sign-out */
    }
    if (!same) warmCli.stop('you signed out or switched accounts')
  })
}

let watching = false
/** Sign-out, an owner change and quit end the child at once (the gate also re-checks them on every ask). */
function watchOwnership(): void {
  if (watching) return
  watching = true
  try {
    subscribeSpeechAuthLeaseInvalidation(stopIfOwnerChanged)
    onMemoryPartitionChange(() => warmCli.stop('the signed-in memory changed'))
    onChildProxyChange(() => warmCli.stopIfIdle('the network proxy changed'))
    app?.once?.('will-quit', () => warmCli.stop('Métis is quitting'))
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
