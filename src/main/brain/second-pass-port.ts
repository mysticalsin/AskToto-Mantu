import type { Settings } from '@shared/ipc'
import { runAsMaintenance } from '../infra/scheduler/maintenance'
import { pace } from '../infra/scheduler/timers'
import { extractionWindowSize, prepareMeetingWindows } from './extraction-normalization'
import { pickProviderCandidates, runCompletion, updateIndex } from './ingest'
import type { SecondPassDeps } from './second-pass-backfill'

/**
 * The live dependencies of the second-pass backfill: the extraction's own provider routing (so the fleet model policy,
 * allowed providers and local-first rules apply unchanged), its window sizing and redaction, the ingest index writer,
 * and the scheduler's pause and maintenance slot. The model-work gate is the same one ingest and backfill use.
 */
export const liveSecondPassDeps: SecondPassDeps = {
  complete: (system, user, id) => {
    const s = currentSettings()
    return runCompletion(s, system, user, id)
  },
  fit: (s) => {
    const first = pickProviderCandidates(s, 'default')[0]
    if (!first) return null
    const fit = extractionWindowSize(first, 0)
    return { local: fit.local, size: fit.size }
  },
  windows: (s, md, size) => prepareMeetingWindows(s.redactSensitive, md, size),
  updateIndex: (s, mutate) => updateIndex(s, mutate),
  pace,
  maintenance: (work) => runAsMaintenance(work)
}

let currentSettings: () => Settings = () => {
  throw new Error('Second-pass settings are not wired.')
}
/** Main wires the settings reader once (registerBrainIpc), so `complete` always routes with the live settings. */
export function setSecondPassSettings(read: () => Settings): void {
  currentSettings = read
}
