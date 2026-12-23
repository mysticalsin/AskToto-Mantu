import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('electron')
vi.mock('../../logger', () => ({ auditLog: vi.fn(), mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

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

  it('every unattended job asks before it starts', () => {
    const src = (file: string): string => readFileSync(join(__dirname, '../..', file), 'utf8')
    expect(src('index.ts')).toContain('meetingListening: isMeetingListening')
    expect(src('index.ts')).toContain("whenUnattendedMayRun('retention')")
    expect(src('brain/ingest.ts')).toContain("takeUnattendedStep('reconcile')")
    expect(src('brain/ingest.ts')).toContain("whenUnattendedMayRun('resume')")
    expect(src('brain/ingest.ts')).toContain('holdJobForMeeting(j, pump)')
    expect(src('brain/intelligence-index.ts')).toContain("whenUnattendedMayRun('pass')")
    expect(src('brain/consolidate.ts')).toContain("whenUnattendedMayRun('consolidate')")
    expect(src('brain/brain-governance.ts')).toContain("whenUnattendedMayRun('brain-retention')")
    expect(src('lifecycle/boot-sequence-helpers.ts')).toContain("whenUnattendedMayRun('brain-sync')")
    expect(src('lifecycle/post-install-models.ts')).toContain('whenMeetingOver()')
    expect(src('graphify.ts')).toContain('meetingListening()')
    expect(src('updater.ts')).toContain('whenMeetingOver()')
  })
})
