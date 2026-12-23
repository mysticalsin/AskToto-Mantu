/**
 * Brain governance runtime (enterprise plan S4): the one place that connects the signed Operator brain policy, the
 * retention sweep, its schedule and the content-free filter reporting to the running app. Registered from
 * registerBrainIpc (FF-09: nothing here goes in index.ts).
 *
 *   policy provider    every brain decision reads the live policy: a managed seat that cannot show a verified policy
 *                      gets the safest one (no new ingest); an unmanaged seat gets the plan defaults.
 *   on policy change   a VERIFIED policy is handed to setAdminBrainRetentionPolicy (switching recruiting off retracts
 *                      what is stored); the sweep runs soon so skipped meetings are re-evaluated. An unverified
 *                      (fail-closed) policy never triggers a retraction.
 *   schedule           the sweep runs through infra/scheduler, never its own timer.
 */
import type { Settings } from '@shared/ipc'
import { brainPolicyOverride } from '@shared/brain-policy'
import { adminBrainPolicyStatus, primeBrainPolicy, setBrainPolicyChangeListener } from '../brain-policy-client'
import { startRetentionSweepSchedule } from '../infra/scheduler/retention-sweep-schedule'
import { whenUnattendedMayRun } from '../infra/scheduler/meeting-quiet'
import { mainLog } from '../logger'
import { recordOperatorBrainFilter } from '../operator-ingest'
import { setBrainFilterSink } from './brain-filter-sink'
import type { CallTypeIngestPort } from './call-type-wiring'
import { runRetentionSweep } from './retention-sweep'
import { setAdminBrainPolicyProvider, setAdminBrainRetentionPolicy } from './retention-stage'
import {
  attachFoundation,
  detachFoundation,
  runDueFoundationHealth,
  scheduleFoundationMigration
} from './foundation/wire'

export interface BrainGovernanceDeps {
  settings: () => Settings
  port: CallTypeIngestPort
  /** Signed in: the sweep touches nothing for a signed-out profile. */
  requireAuth: () => boolean
}

let stopSchedule: (() => void) | null = null

export function startBrainGovernance(deps: BrainGovernanceDeps): void {
  stopBrainGovernance()
  attachFoundation()
  scheduleFoundationMigration(deps.settings())
  const status = () => adminBrainPolicyStatus(deps.settings())
  // Live and fail-closed from the first decision: the provider answers before any cache has been read.
  setAdminBrainPolicyProvider(() => {
    const { body } = status()
    return body ? brainPolicyOverride(body) : undefined
  })
  setBrainFilterSink((event) => recordOperatorBrainFilter(deps.settings(), event))

  const schedule = startRetentionSweepSchedule(async () => {
    if (!deps.requireAuth()) return { more: false }
    await whenUnattendedMayRun('brain-retention')
    try {
      const result = await runRetentionSweep(deps.settings(), deps.port)
      await runDueFoundationHealth(deps.settings()).catch(() => undefined)
      return result
    } catch (error) {
      mainLog.warn(`[brain] retention sweep failed: ${error instanceof Error ? error.message : String(error)}`)
      return { more: false }
    }
  })
  stopSchedule = schedule.stop

  const apply = (): void => {
    const { body, verified } = status()
    // Only a verified answer may retract (employment 'exclude' deletes stored recruiting data).
    if (verified) setAdminBrainRetentionPolicy(body ? brainPolicyOverride(body) : undefined)
    schedule.runSoon()
  }
  setBrainPolicyChangeListener(apply)
  void primeBrainPolicy(deps.settings()).catch((error) =>
    mainLog.warn(`[brain] policy cache could not be read: ${error instanceof Error ? error.message : String(error)}`)
  )
}

export function stopBrainGovernance(): void {
  detachFoundation()
  stopSchedule?.()
  stopSchedule = null
  setBrainPolicyChangeListener(null)
  setAdminBrainPolicyProvider(null)
  setBrainFilterSink(null)
}
