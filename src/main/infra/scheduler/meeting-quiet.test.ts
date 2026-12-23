import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'

vi.mock('electron')
const provisioning = vi.hoisted(() => vi.fn())
vi.mock('../../speaker-model-ensure', () => ({ ensureSpeakerEmbeddingModel: provisioning.mockResolvedValue(true) }))
vi.mock('../../speaker-segmentation-ensure', () => ({ ensureSegmentationModel: async () => null }))
vi.mock('../../lifecycle/speech-retry-wiring', () => ({ startSpeechDownloadRetry: () => undefined }))
vi.mock('../../lifecycle/speech-speed-wiring', () => ({ runSpeechSpeedCheck: async () => undefined }))
vi.mock('../../logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { runConsolidationIfDue } from '../../brain/consolidate'
import { triggerDefaultPostInstallModels } from '../../lifecycle/post-install-models'
import { resetMaintenanceGateForTests, runAsMaintenance, settlePriorExit, startMaintenanceGate } from './maintenance'
import {
  configureMeetingQuiet,
  holdJobForMeeting,
  meetingListening,
  QUIET_FLOOR_MS,
  resetMeetingQuietForTests,
  takeUnattendedStep,
  whenMeetingOver,
  whenUnattendedMayRun
} from './meeting-quiet'

describe('unattended work waits for the end of a meeting', () => {
  let listening = false
  let clock = 1_000_000
  let queue: Array<() => void> = []
  const schedule = (run: () => void): void => {
    queue.push(run)
  }
  /** One poll of every waiting timer. */
  const poll = async (): Promise<void> => {
    for (const run of queue.splice(0)) run()
    await new Promise((resolve) => setImmediate(resolve))
  }
  const configure = (strong: boolean): void =>
    configureMeetingQuiet({ listening: () => listening, strong, now: () => clock, schedule })

  beforeEach(() => {
    listening = false
    clock = 1_000_000
    queue = []
    resetMeetingQuietForTests()
    resetMaintenanceGateForTests()
  })
  afterEach(() => {
    resetMeetingQuietForTests()
    resetMaintenanceGateForTests()
  })

  it('runs at once when no meeting is listening, and before anything is configured', async () => {
    expect(takeUnattendedStep('pass')).toBe(true)
    configure(false)
    expect(meetingListening()).toBe(false)
    expect(takeUnattendedStep('pass')).toBe(true)
    await whenUnattendedMayRun('pass')
    await whenMeetingOver()
    expect(queue).toHaveLength(0)
  })

  it('a weak PC holds the work for the whole meeting, however long, and resumes in the pause after it', async () => {
    configure(false)
    listening = true
    let ran = false
    void whenUnattendedMayRun('pass').then(() => (ran = true))
    clock += 5 * QUIET_FLOOR_MS // also what a sleep during the meeting looks like
    await poll()
    expect(ran).toBe(false)
    listening = false // Stop, a crashed window and a sign-out all release the meeting
    await poll()
    expect(ran).toBe(true)
  })

  it('deleting old meetings waits at most one hour, on a weak PC too, even if the meeting never ends', () => {
    configure(false)
    listening = true
    for (const duty of ['retention', 'brain-retention']) expect(takeUnattendedStep(duty)).toBe(false)
    clock += QUIET_FLOOR_MS - 1
    expect(takeUnattendedStep('retention')).toBe(false)
    clock += 1
    for (const duty of ['retention', 'brain-retention']) expect(takeUnattendedStep(duty)).toBe(true)
    expect(takeUnattendedStep('pass')).toBe(false)
    clock += QUIET_FLOOR_MS - 1
    expect(takeUnattendedStep('retention')).toBe(false)
    clock += 1
    expect(takeUnattendedStep('retention')).toBe(true)
  })

  it('a strong PC that never stops listening gets one small step of each kind per hour', () => {
    configure(true)
    listening = true
    expect(takeUnattendedStep('job')).toBe(false)
    clock += QUIET_FLOOR_MS
    expect(takeUnattendedStep('job')).toBe(true)
    expect(takeUnattendedStep('job')).toBe(false)
    expect(takeUnattendedStep('reconcile')).toBe(true)
    clock += QUIET_FLOOR_MS - 1
    expect(takeUnattendedStep('job')).toBe(false)
    clock += 1
    expect(takeUnattendedStep('job')).toBe(true)
  })

  it('a download or a graph build never uses the hourly step', async () => {
    configure(true)
    listening = true
    let ran = false
    void whenMeetingOver().then(() => (ran = true))
    clock += 3 * QUIET_FLOOR_MS
    await poll()
    expect(ran).toBe(false)
    listening = false
    await poll()
    expect(ran).toBe(true)
  })

  it('holds an automatic backfill job, never one a person asked for, and pumps again after the meeting', async () => {
    configure(false)
    listening = true
    const resume = vi.fn()
    expect(holdJobForMeeting({ origin: 'backfill', trigger: 'user' }, resume)).toBe(false)
    expect(holdJobForMeeting({ origin: 'live', trigger: 'automatic' }, resume)).toBe(false)
    expect(holdJobForMeeting({ origin: 'backfill', trigger: 'automatic' }, resume)).toBe(true)
    expect(holdJobForMeeting({ origin: 'backfill', trigger: 'automatic' }, resume)).toBe(true)
    listening = false
    await poll()
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('the maintenance gate starts no unattended model work during a meeting', async () => {
    const gate: Array<() => void> = []
    listening = true
    startMaintenanceGate({
      interactiveActive: () => false,
      meetingListening: () => listening,
      uptimeMs: () => 10 * 60_000,
      schedule: (run) => {
        gate.push(run)
      }
    })
    settlePriorExit({ unclean: false } as never)
    const work = vi.fn()
    const done = runAsMaintenance(work)
    await new Promise((resolve) => setImmediate(resolve))
    expect(work).not.toHaveBeenCalled()
    listening = false
    for (const run of gate.splice(0)) run()
    await done
    expect(work).toHaveBeenCalledTimes(1)
  })

  it('the daily consolidation and the model downloads wait for Stop', async () => {
    configure(false)
    listening = true
    let consolidated = false
    void runConsolidationIfDue({ meetingsFolder: join(tmpdir(), 'northwind-absent') } as Settings).then(
      () => (consolidated = true),
      () => (consolidated = true)
    )
    triggerDefaultPostInstallModels(
      () => ({}) as Settings,
      () => [] as never,
      () => listening
    )
    await poll()
    expect(consolidated).toBe(false)
    expect(provisioning).not.toHaveBeenCalled()
    listening = false
    await poll()
    expect(provisioning).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(consolidated).toBe(true))
  })
})
