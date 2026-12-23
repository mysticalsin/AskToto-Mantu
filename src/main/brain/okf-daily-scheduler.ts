/**
 * Daily device-open scheduler for Mantu Intelligence OKF Self-Cleaning Organizer.
 * Runs automatically ONCE PER LOCAL CALENDAR DAY whenever the device is open (NO fixed clock time):
 * triggers deferred after boot, on OS wake/resume or unlock-screen, and on a lightweight hourly check
 * for devices left open across midnight. Never blocks startup; single-flight guarded.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { powerMonitor } from 'electron'
import type { BrainRead } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { mainLog, auditLog } from '../logger'
import {
  OKF_DIR_NAME,
  readOkfState,
  runOkfDailyOrganize,
  shouldRunDailyOkf,
  type OkfOrganizeReceipt
} from './okf-daily-organizer'

export interface OkfDailySchedulerDeps {
  getSettings: () => Settings
  requireAuth: () => boolean
  brainDir: (s: Settings) => string
  readBrainDashboard: (s: Settings) => Promise<BrainRead>
  now?: () => number
}

let inFlight: Promise<{ ran: boolean; skipped?: 'already-ran-today'; receipt: OkfOrganizeReceipt | null }> | null = null
let stopSchedulerFn: (() => void) | null = null

export async function triggerOkfOrganize(
  deps: OkfDailySchedulerDeps,
  options: { force: boolean; reason: 'boot' | 'resume' | 'unlock' | 'daily-tick' | 'force-click' }
): Promise<{
  ok: boolean
  ran: boolean
  skipped?: 'already-ran-today' | 'empty' | 'signed-out'
  receipt: OkfOrganizeReceipt | null
  error?: string
}> {
  if (!deps.requireAuth()) {
    return {
      ok: false,
      ran: false,
      skipped: 'signed-out',
      receipt: null,
      error: 'Sign in with your Mantu account first.'
    }
  }
  if (inFlight) {
    try {
      const pending = await inFlight
      return { ok: true, ...pending }
    } catch {
      return { ok: false, ran: false, receipt: null, error: 'Organizer is already running.' }
    }
  }
  const nowMs = deps.now ? deps.now() : Date.now()
  const settings = deps.getSettings()
  const dir = deps.brainDir(settings)
  if (!options.force) {
    const state = readOkfState(dir)
    if (!shouldRunDailyOkf(state, nowMs)) {
      return { ok: true, ran: false, skipped: 'already-ran-today', receipt: state.lastSummary }
    }
  }

  const run = (async () => {
    const brain = await deps.readBrainDashboard(settings)
    const hasExistingOkf = existsSync(join(dir, OKF_DIR_NAME))
    // Only skip an empty brain when no OKF directory exists yet; if OKF pages were previously published,
    // still run organize so emptying the brain prunes stale managed pages cleanly.
    if (!options.force && !hasExistingOkf && (brain.meetings?.length ?? 0) === 0 && (brain.people?.length ?? 0) === 0) {
      return { ran: false, receipt: readOkfState(dir).lastSummary }
    }
    return runOkfDailyOrganize({ brainDir: dir, brain, force: options.force, nowMs })
  })()

  inFlight = run
  try {
    const result = await run
    if (result.ran && result.receipt) {
      auditLog('brain.okf.organize' as Parameters<typeof auditLog>[0], {
        reason: options.reason,
        forced: options.force,
        engine: result.receipt.engine,
        meetings: result.receipt.meetings,
        people: result.receipt.people,
        connections: result.receipt.connections,
        filesWritten: result.receipt.filesWritten,
        filesPruned: result.receipt.filesPruned,
        durationMs: result.receipt.durationMs
      })
    }
    return { ok: true, ...result }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Organizer failed.'
    mainLog.warn(`[okf] daily organize failed (${options.reason}): ${msg}`)
    return { ok: false, ran: false, receipt: null, error: 'Could not organize Second Brain. Try again.' }
  } finally {
    inFlight = null
  }
}

export function startOkfDailyScheduler(deps: OkfDailySchedulerDeps): () => void {
  stopOkfDailyScheduler()

  const kick = (reason: 'boot' | 'resume' | 'unlock' | 'daily-tick'): void => {
    void triggerOkfOrganize(deps, { force: false, reason }).catch(() => undefined)
  }

  // Deferred 5s after boot so startup is never slowed down.
  const bootTimer = setTimeout(() => kick('boot'), 5_000)
  bootTimer.unref?.()

  // Lightweight hourly check handles laptops left awake across local midnight (0 work if already ran today).
  const hourlyTimer = setInterval(() => kick('daily-tick'), 60 * 60 * 1_000)
  hourlyTimer.unref?.()

  const onResume = (): void => kick('resume')
  const onUnlock = (): void => kick('unlock')
  let attachedPower = false
  try {
    if (powerMonitor && typeof powerMonitor.on === 'function') {
      powerMonitor.on('resume', onResume)
      powerMonitor.on('unlock-screen', onUnlock)
      attachedPower = true
    }
  } catch {
    /* non-fatal in headless tests */
  }

  stopSchedulerFn = () => {
    clearTimeout(bootTimer)
    clearInterval(hourlyTimer)
    if (attachedPower) {
      try {
        powerMonitor.removeListener('resume', onResume)
        powerMonitor.removeListener('unlock-screen', onUnlock)
      } catch {
        /* ignore */
      }
    }
  }
  return stopSchedulerFn
}

export function stopOkfDailyScheduler(): void {
  stopSchedulerFn?.()
  stopSchedulerFn = null
}
