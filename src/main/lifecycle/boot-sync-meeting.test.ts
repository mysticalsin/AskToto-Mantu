import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

const sync = vi.hoisted(() => vi.fn(async () => ({ indexed: 0 })))
vi.mock('electron')
vi.mock('../mode-skills', () => ({ setModeSkillsOverlayRoot: () => undefined }))
vi.mock('../brain/deterministic-extraction', () => ({
  ensureDeterministicMeetingGraph: async () => undefined,
  syncDeterministicMeetingsIfNoProvider: sync
}))
vi.mock('../brain/consolidate', () => ({ runConsolidationIfDue: async () => undefined }))
vi.mock('../brain/brain-repairs', () => ({ runBrainRepairs: async () => undefined }))
vi.mock('../brain/ingest', () => ({
  reconcileMeetingsInBackground: async () => undefined,
  resumeBackfillIfPending: async () => undefined,
  reviveRowsForAi: async () => false,
  setIngestSettledHook: () => undefined
}))
vi.mock('../brain/intelligence-index', () => ({ catchUpIntelligenceIndexIfNeeded: async () => undefined }))
vi.mock('../brain/own-domains', () => ({ deriveOwnDomains: () => [] }))
vi.mock('../graphify', () => ({ syncGraphFromBrain: async () => false }))
vi.mock('../memory-partition/memory-access', () => ({ currentPartitionId: () => 'northwind' }))

import { configureMeetingQuiet, resetMeetingQuietForTests } from '../infra/scheduler/meeting-quiet'
import { createBrainBootSync } from './boot-sequence-helpers'

describe('the launch sync of saved meetings', () => {
  afterEach(() => resetMeetingQuietForTests())

  it('waits for a meeting that started with the app', async () => {
    let listening = true
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const done = createBrainBootSync({
      getSettings: () => ({}) as Settings,
      authStatus: () => ({}),
      notifySettingsChanged: () => undefined,
      recoverTeamsCrashedSession: async () => undefined,
      logWarn: () => undefined,
      logError: () => undefined
    }).syncDeterministicBrainAndGraphOnBoot()
    await new Promise((resolve) => setImmediate(resolve))
    expect(sync).not.toHaveBeenCalled()
    listening = false
    for (const run of polls.splice(0)) run()
    await done
    expect(sync).toHaveBeenCalledTimes(1)
  })
})
