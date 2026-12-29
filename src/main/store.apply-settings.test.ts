import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A disk that does not answer until it is told to, and a count of the calls that would have made the app wait for it.
const disk = vi.hoisted(() => ({ stopped: false, fails: '', waits: [] as string[], answer: [] as (() => void)[] }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[1] === 'w') {
        if (disk.stopped) await new Promise<void>((resolve) => disk.answer.push(resolve))
        if (disk.fails) throw Object.assign(new Error(disk.fails), { code: disk.fails, syscall: 'open' })
      }
      return actual.open(...args)
    }
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    fsyncSync: (fd: number) => {
      disk.waits.push('fsyncSync')
      actual.fsyncSync(fd)
    }
  }
})
const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir, isPackaged: false, on: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  dialog: { showMessageBox: async () => undefined, showErrorBox: () => undefined }
}))

import { forgetHeldWrite } from './infra/storage/held-writes'
import { getSettingsObservationEpoch } from './settings-observation'
import { applySettings, getSettings, recordMeetingSummarized, resetSettingsCacheForTests, setSettings } from './store'

/** What a restart would read. */
const onDisk = (): ReturnType<typeof getSettings> => {
  resetSettingsCacheForTests()
  return getSettings()
}
const answer = (): void => {
  disk.stopped = false
  for (const go of disk.answer.splice(0)) go()
}

beforeEach(() => {
  profile.dir = mkdtempSync(join(tmpdir(), 'apply-settings-'))
  vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', '1')
  forgetHeldWrite()
  resetSettingsCacheForTests()
  Object.assign(disk, { stopped: false, fails: '', waits: [], answer: [] })
  setSettings({ temperature: 0.2 })
  disk.waits = []
})
afterEach(() => {
  answer()
  forgetHeldWrite()
  vi.unstubAllEnvs()
  rmSync(profile.dir, { recursive: true, force: true })
})

describe('a settings change while the disk does not answer', () => {
  it('counts at once, does not make the app wait, and is on disk when it is reported saved', async () => {
    disk.stopped = true
    const { settings, saved } = applySettings({ temperature: 0.7 })
    expect(settings.temperature).toBe(0.7)
    expect(getSettings().temperature).toBe(0.7)
    let done = false
    void saved.then(() => {
      done = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done).toBe(false)
    answer()
    await saved
    expect(disk.waits).toEqual([])
    expect(onDisk().temperature).toBe(0.7)
    expect(readdirSync(profile.dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('keeps every one of several changes, also one that waits for the disk in between', async () => {
    disk.stopped = true
    const first = applySettings({ temperature: 0.7 })
    const second = applySettings({ screenAsk: false })
    setSettings({ keepOnTop: true })
    const third = applySettings({ askFollowUpMemory: false })
    answer()
    await Promise.all([first.saved, second.saved, third.saved])
    const kept = { temperature: 0.7, screenAsk: false, keepOnTop: true, askFollowUpMemory: false }
    expect(onDisk()).toMatchObject(kept)
  })

  it('is written by a quit, and one that comes after that is on disk at once', async () => {
    vi.resetModules() // a quit cannot be taken back: the other tests keep their app
    const store = await import('./store')
    const { flushHeldWrites } = await import('./infra/storage/held-writes')
    rmSync(join(profile.dir, 'settings.json')) // sealed with the key of the other tests
    disk.stopped = true
    store.applySettings({ temperature: 0.7 })
    expect(flushHeldWrites()).toEqual([])
    store.resetSettingsCacheForTests()
    expect(store.getSettings().temperature).toBe(0.7)
    const late = store.applySettings({ temperature: 0.8 })
    store.resetSettingsCacheForTests()
    expect(store.getSettings().temperature).toBe(0.8)
    expect((await late.saved).temperature).toBe(0.8)
  })

  it('counts a finished meeting without making the app wait', async () => {
    disk.stopped = true
    const saved = recordMeetingSummarized(42)
    expect(getSettings().usageStats).toMatchObject({ meetingsSummarized: 1, conversationMinutes: 42 })
    answer()
    await saved
    expect(disk.waits).toEqual([])
    expect(onDisk().usageStats).toMatchObject({ meetingsSummarized: 1, conversationMinutes: 42 })
  })
})

describe('a settings change that is saved', () => {
  it('is reported with the settings that are on disk, not with a newer change that may still fail', async () => {
    disk.stopped = true
    const first = applySettings({ temperature: 0.7 })
    await vi.waitFor(() => expect(disk.answer).toHaveLength(1), { timeout: 15_000 }) // on its way
    const skipped = applySettings({ temperature: 0.8 })
    const last = applySettings({ temperature: 0.9 })
    disk.answer.splice(0)[0]()
    expect((await first.saved).temperature).toBe(0.7)
    expect(getSettings().temperature).toBe(0.9)
    answer()
    expect((await last.saved).temperature).toBe(0.9)
    expect((await skipped.saved).temperature).toBe(0.9)
  })

  it('is not taken for a second change when it reaches the disk', async () => {
    const { settings, saved } = applySettings({ temperature: 0.7 })
    const epoch = getSettingsObservationEpoch()
    await saved
    expect(getSettings()).toBe(settings)
    expect(getSettingsObservationEpoch()).toBe(epoch)
  })

  it('that cannot be written is reported as before, and the old values are back', async () => {
    disk.fails = 'ENOSPC'
    const { saved } = applySettings({ temperature: 0.7 })
    await expect(saved).rejects.toThrow(/Couldn't save settings.*ENOSPC/)
    expect(getSettings().temperature).toBe(0.2)
    disk.fails = ''
    await applySettings({ temperature: 0.8 }).saved
    expect(onDisk().temperature).toBe(0.8)
  })
})
