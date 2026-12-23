import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'

const run = vi.hoisted(() => ({
  exec: vi.fn(async () => {
    throw new Error('no interpreter in this test')
  }),
  settings: {} as Settings
}))
vi.mock('electron')
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile: unknown = vi.fn()
  ;(execFile as Record<symbol, unknown>)[promisify.custom] = run.exec
  return { execFile, spawn: vi.fn() }
})
vi.mock('./store', () => ({
  getSettings: () => run.settings,
  getApiKey: () => '',
  hasApiKey: () => false,
  getAllowedProviders: () => null
}))

import { scheduleRebuild } from './graphify'
import { configureMeetingQuiet, resetMeetingQuietForTests } from './infra/scheduler/meeting-quiet'

describe('a graph rebuild asked for during a meeting', () => {
  let folder = ''
  afterEach(() => {
    vi.useRealTimers()
    resetMeetingQuietForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('lets its caller go at once, so a discard never waits, and builds after the meeting', async () => {
    vi.useFakeTimers()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-graphquiet-'))
    run.settings = {
      graphifyEnabled: true,
      graphifyAutoRebuild: true,
      publishBrainPages: true,
      meetingsFolder: folder
    } as Settings
    let listening = true
    configureMeetingQuiet({ listening: () => listening, strong: false })
    const settled = vi.fn()
    await scheduleRebuild(undefined, settled)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(run.exec).not.toHaveBeenCalled()
    listening = false
    await vi.advanceTimersByTimeAsync(5_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(run.exec).toHaveBeenCalled())
  })
})
