import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { setModeSkillsOverlayRoot } from '../mode-skills'
import {
  ensureDeterministicMeetingGraph,
  syncDeterministicMeetingsIfNoProvider
} from '../brain/deterministic-extraction'
import { runConsolidationIfDue } from '../brain/consolidate'
import { runBrainRepairs } from '../brain/brain-repairs'
import {
  reconcileMeetingsInBackground,
  resumeBackfillIfPending,
  reviveRowsForAi,
  setIngestSettledHook
} from '../brain/ingest'
import { catchUpIntelligenceIndexIfNeeded } from '../brain/intelligence-index'
import { deriveOwnDomains } from '../brain/own-domains'
import { syncGraphFromBrain } from '../graphify'
import { currentPartitionId } from '../memory-partition/memory-access'
import type { RunObservability } from '../infra/observability/run-observability'
import { whenUnattendedMayRun } from '../infra/scheduler/meeting-quiet'

export function createBootStepRunner(deps: {
  getObservability: () => RunObservability | null
  logError: (message: string, error: unknown) => void
  auditLog: (event: string, data: Record<string, unknown>) => void
}): (name: string, fn: () => void) => void {
  const { getObservability, logError, auditLog } = deps
  return (name, fn) => {
    const run = (): void => {
      try {
        fn()
      } catch (e) {
        logError(`[boot] ${name} failed:`, e)
        auditLog('app.error.boot_step', { step: name, message: e, recoveryStatus: 'continued' })
      }
    }
    const obs = getObservability()
    if (obs) obs.timePhase(name, run)
    else run()
  }
}

export function applyBootOperatorEnvOverrides(
  userDataDir: string,
  getSettings: () => Settings,
  setSettings: (patch: Partial<Settings>) => Settings
): void {
  setModeSkillsOverlayRoot(join(userDataDir, 'skills-overrides'))
  const boot = getSettings()
  if (!boot.operatorUrl && process.env.METIS_OPERATOR_URL && /^https:\/\//i.test(process.env.METIS_OPERATOR_URL)) {
    setSettings({ operatorUrl: process.env.METIS_OPERATOR_URL.trim() })
  }
  if (!boot.operatorIngestSecret && process.env.METIS_OPERATOR_INGEST_SECRET) {
    setSettings({ operatorIngestSecret: process.env.METIS_OPERATOR_INGEST_SECRET })
  }
}

export interface BrainBootSyncDeps {
  getSettings: () => Settings
  authStatus: () => { email?: string; domain?: string }
  notifySettingsChanged: () => void
  recoverTeamsCrashedSession: () => Promise<unknown>
  logWarn: (message: string, detail?: unknown) => void
  logError: (message: string, detail?: unknown) => void
}

export function createBrainBootSync(deps: BrainBootSyncDeps) {
  const { getSettings, authStatus, notifySettingsChanged, recoverTeamsCrashedSession, logWarn, logError } = deps

  const currentOwnDomains = (): string[] => {
    const status = authStatus()
    return deriveOwnDomains({ email: status.email, domain: status.domain })
  }

  const syncDeterministicBrainAndGraphOnBoot = async (): Promise<void> => {
    await whenUnattendedMayRun('brain-sync')
    if (!currentPartitionId()) return
    const s = getSettings()
    const { indexed } = await syncDeterministicMeetingsIfNoProvider(s, { ownDomains: currentOwnDomains() })
    const synced = await syncGraphFromBrain(s).catch(() => false)
    if (indexed > 0 || synced) notifySettingsChanged()
  }

  const wireBrainPostIngestLifecycle = (): void => {
    setIngestSettledHook(async (event) => {
      if (!event.ok && !event.unreadable && event.source === 'meetings') {
        await ensureDeterministicMeetingGraph(event.settings, event.file, {
          ownDomains: currentOwnDomains()
        }).catch((e) =>
          logWarn('[brain] deterministic fallback extraction failed:', e instanceof Error ? e.message : e)
        )
      }
      await syncGraphFromBrain(event.settings).catch((e) =>
        logWarn('[graphify] brain graph sync failed:', e instanceof Error ? e.message : e)
      )
      notifySettingsChanged()
    })
  }

  const runDeferredBrainBoot = (): void => {
    wireBrainPostIngestLifecycle()
    void reviveRowsForAi(getSettings())
      .then(() => resumeBackfillIfPending())
      .catch((e) => logWarn('[boot] resumeBackfillIfPending failed:', e))
    // Cleanups wait and run in batches, off the start path; what they queue is resumed when they end.
    void runBrainRepairs(getSettings())
      .then(() => resumeBackfillIfPending())
      .catch((e) => logWarn('[boot] brain repairs failed:', e))
    void reconcileMeetingsInBackground().catch((e) => logWarn('[boot] reconcileMeetingsInBackground failed:', e))
    void syncDeterministicBrainAndGraphOnBoot().catch((e) =>
      logWarn('[boot] syncDeterministicBrainAndGraphOnBoot failed:', e)
    )
    void catchUpIntelligenceIndexIfNeeded().catch((e) => logError('[intelligence-index] launch catch-up failed:', e))
    void runConsolidationIfDue().catch((e) => logWarn('[brain] demoted consolidation check failed:', e))
    void recoverTeamsCrashedSession().catch(() => undefined)
  }

  return {
    currentOwnDomains,
    syncDeterministicBrainAndGraphOnBoot,
    wireBrainPostIngestLifecycle,
    runDeferredBrainBoot
  }
}
