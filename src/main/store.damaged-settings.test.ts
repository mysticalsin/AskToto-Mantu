/**
 * A damaged settings.json must not lock the app for good, a newer profile must be left alone with its own message,
 * and a refused key read must not be remembered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { getApiKey, getSettings, hasApiKey, resetSettingsCacheForTests, setApiKey, setSettings } from './store'
import { resetSecretKeyCache } from './secrets'
import { mainLog } from './logger'

vi.mock('electron')
const shown = vi.hoisted(() => vi.fn(async (_options: { message: string; detail?: string }) => ({ response: 0 })))
vi.mock('./lifecycle/overlay-native-dialog', () => ({ showOverlayMessageBox: shown }))

let userData = ''
const file = (name = 'settings.json'): string => join(userData, name)
const damagedCopies = (): string[] => readdirSync(userData).filter((n) => n.startsWith('settings.json.damaged-'))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'metis-damaged-'))
  vi.mocked(app.getPath).mockImplementation(() => userData)
  resetSecretKeyCache()
  resetSettingsCacheForTests()
  shown.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(userData, { recursive: true, force: true })
})

/** Everything a person may have set that a recovery must not leave on the exposing side. */
const EXPOSED = {
  contentProtection: false,
  encryptTranscripts: false,
  publishBrainPages: true,
  transcriptRetentionDays: 30,
  temperature: 0.33
}
const PROTECTED = {
  contentProtection: true,
  encryptTranscripts: true,
  publishBrainPages: false,
  transcriptRetentionDays: 0
}

/** A real encrypted settings file, cut off, as a half-finished sync leaves it. */
function cutEncryptedSettings(): Buffer {
  setSettings({ temperature: 0.5 })
  const bytes = readFileSync(file())
  const cut = bytes.subarray(0, bytes.length - 5)
  writeFileSync(file(), cut)
  resetSettingsCacheForTests()
  return cut
}

/** Notices show seconds later, so one from an earlier case can arrive now: pick the one by its content. */
const noticeWith = async (text: string): Promise<string> => {
  const find = (): string | undefined =>
    shown.mock.calls.map((call) => call[0].detail ?? '').find((d) => d.includes(text))
  await vi.waitFor(() => expect(find()).toBeDefined(), { timeout: 8_000 })
  return find()!
}

describe('damaged settings.json', () => {
  for (const [label, bytes] of [
    ['empty', Buffer.alloc(0)],
    ['zero-filled', Buffer.alloc(64)],
    ['not JSON', Buffer.from('{ half a file')],
    ['JSON that is not an object', Buffer.from('null')]
  ] as const) {
    it(`${label}: keeps the bytes aside and lets saves through`, () => {
      writeFileSync(file(), bytes)

      expect(getSettings().onboardingDone).toBe(false)
      expect(setSettings({ onboardingDone: true }).onboardingDone).toBe(true)

      const copies = damagedCopies()
      expect(copies).toHaveLength(1)
      expect(readFileSync(file(copies[0]))).toEqual(bytes)
    })
  }

  it('uses the backup made before a migration instead of starting fresh', () => {
    writeFileSync(file('settings.json.pre-v3.bak'), JSON.stringify({ temperature: 0.11 }))
    writeFileSync(file('settings.json.pre-v8.bak'), JSON.stringify({ temperature: 0.22 }))
    writeFileSync(file(), '')

    expect(getSettings().temperature).toBe(0.22)
    setSettings({ onboardingDone: true })
    resetSettingsCacheForTests()
    expect(getSettings().temperature).toBe(0.22)
  })

  it('never overwrites an earlier damaged copy', () => {
    writeFileSync(file(), 'first damage')
    getSettings()
    writeFileSync(file(), 'second damage')
    resetSettingsCacheForTests()
    getSettings()

    expect(
      damagedCopies()
        .map((n) => readFileSync(file(n), 'utf8'))
        .sort()
    ).toEqual(['first damage', 'second damage'])
  })

  it('tells the person what happened and where the old file is', async () => {
    writeFileSync(file(), '')
    getSettings()

    await noticeWith(file(damagedCopies()[0]))
  }, 10_000)

  it('leaves a file it cannot read in place and still refuses to save', () => {
    mkdirSync(file())

    getSettings()

    expect(() => setSettings({ onboardingDone: true })).toThrow(/can't read its existing settings file/)
    expect(damagedCopies()).toEqual([])
  })
})

describe('every recovery ends on the protected side', () => {
  for (const [label, backup] of [
    ['from a migration backup', 'settings.json.pre-v8.bak'],
    ['from the recovered copy', 'settings.json.recovered']
  ] as const) {
    it(`${label}: hiding and encryption on, publishing and auto delete off`, () => {
      writeFileSync(file(backup), JSON.stringify(EXPOSED))
      writeFileSync(file(), '')

      expect(getSettings()).toMatchObject({ ...PROTECTED, temperature: 0.33 })
      resetSettingsCacheForTests()
      expect(getSettings()).toMatchObject({ ...PROTECTED, temperature: 0.33 })
    })
  }

  it('from defaults: hiding from screen share is on', () => {
    writeFileSync(file(), '')

    expect(getSettings()).toMatchObject(PROTECTED)
  })

  it('when settings.json is gone and only the recovered copy is left', () => {
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))

    expect(getSettings()).toMatchObject(PROTECTED)
  })

  it('leaves a value company policy sets to the policy', () => {
    writeFileSync(file('managed-config.json'), JSON.stringify({ transcriptRetentionDays: 90 }))
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))
    writeFileSync(file(), '')

    expect(getSettings()).toMatchObject({ ...PROTECTED, transcriptRetentionDays: 90 })
  })

  it('does not use the same recovered copy a second time', () => {
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))
    writeFileSync(file(), '')
    getSettings()

    rmSync(file())
    resetSettingsCacheForTests()

    expect(getSettings().temperature).not.toBe(0.33)
    expect(existsSync(file('settings.json.recovered'))).toBe(false)
  })

  it('says what to check and how old the backup is', async () => {
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))
    const old = new Date(Date.now() - 40 * 86_400_000)
    utimesSync(file('settings.json.recovered'), old, old)
    writeFileSync(file(), '')
    getSettings()

    const detail = await noticeWith('40 days ago')

    expect(detail).toContain('40 days ago')
    for (const word of ['screen share', 'automatic saving', 'automatic deletion', 'publishing', 'meetings folder'])
      expect(detail).toContain(word)
    expect(detail).toContain('published earlier')
  }, 10_000)
})

it('names the day of the backup as it was for the person', async () => {
  const zone = process.env.TZ
  process.env.TZ = 'America/Toronto'
  try {
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))
    const evening = new Date('2026-06-02T01:30:00Z')
    utimesSync(file('settings.json.recovered'), evening, evening)
    writeFileSync(file(), '')
    getSettings()

    expect(await noticeWith('days ago (2026-06-0')).toContain('(2026-06-01)')
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
}, 10_000)

it('counts the days since the backup as the calendar does', async () => {
  const zone = process.env.TZ
  process.env.TZ = 'America/Toronto'
  // Eight in the morning; the backup is of eleven in the evening before.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T13:00:00Z') })
  try {
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))
    const evening = new Date('2026-12-30T04:00:00Z')
    utimesSync(file('settings.json.recovered'), evening, evening)
    writeFileSync(file(), '')
    getSettings()

    expect(await noticeWith('(2026-12-29)')).toContain('1 day ago (2026-12-29)')
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
}, 10_000)

describe('there is never a moment without a settings file', () => {
  it('keeps the damaged file in place when the replacement cannot be written, and claims nothing', async () => {
    writeFileSync(file('settings.json.recovered'), JSON.stringify(EXPOSED))
    writeFileSync(file(), 'half a fi')
    mkdirSync(file('settings.json.tmp'))

    const pause = vi.spyOn(Atomics, 'wait')
    getSettings()
    // Not saved, but what is served meanwhile is the backup on the protected side, without a pause at each read.
    expect(getSettings()).toMatchObject({ ...PROTECTED, temperature: 0.33 })
    expect(pause).toHaveBeenCalledTimes(1)
    expect(() => setSettings({ onboardingDone: true })).toThrow(/can't read its existing settings file/)

    expect(readFileSync(file(), 'utf8')).toBe('half a fi')
    expect(existsSync(file('settings.json.recovered'))).toBe(true)
    expect(damagedCopies()).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 3_500))
    const mine = shown.mock.calls.map((call) => call[0].detail ?? '').filter((d) => d.includes(userData))
    expect(mine).toEqual([])
  }, 10_000)
})

describe('what is not damage', () => {
  it('a newer encryption format is refused and left alone', () => {
    const newer = Buffer.from('ATKENC3\nsomething newer')
    writeFileSync(file(), newer)

    getSettings()

    expect(() => setSettings({ onboardingDone: true })).toThrow()
    expect(readFileSync(file())).toEqual(newer)
    expect(damagedCopies()).toEqual([])
  })

  it('a file that reads whole a moment later is used', () => {
    writeFileSync(file(), '{ half')
    vi.spyOn(Atomics, 'wait').mockImplementation(() => {
      writeFileSync(file(), JSON.stringify({ temperature: 0.44 }))
      return 'timed-out'
    })

    expect(getSettings().temperature).toBe(0.44)
    expect(damagedCopies()).toEqual([])
  })
})

describe('a cut-off encrypted settings file', () => {
  it('is moved aside and recovered when the key opens another file of the profile', () => {
    setApiKey('openai', 'fixture-value')
    const cut = cutEncryptedSettings()

    expect(getSettings()).toMatchObject(PROTECTED)
    expect(setSettings({ onboardingDone: true }).onboardingDone).toBe(true)
    expect(damagedCopies().map((n) => readFileSync(file(n)))).toContainEqual(cut)
  })

  it('stays, and saves are refused, when the key is missing', () => {
    setApiKey('openai', 'fixture-value')
    const cut = cutEncryptedSettings()
    rmSync(file('secret-key.bin'))
    resetSecretKeyCache()

    getSettings()

    expect(() => setSettings({ onboardingDone: true })).toThrow()
    expect(readFileSync(file())).toEqual(cut)
    expect(damagedCopies()).toEqual([])
  })
})

describe('damaged copies', () => {
  it('only the newest few are kept', () => {
    for (let i = 0; i < 6; i++) {
      writeFileSync(file(), `damage ${i}`)
      resetSettingsCacheForTests()
      getSettings()
    }

    expect(damagedCopies()).toHaveLength(3)
    expect(damagedCopies().map((n) => readFileSync(file(n), 'utf8'))).toContain('damage 5')
  })

  it('used copies that are set aside later do not push out a damaged file', () => {
    writeFileSync(file(), 'the damaged one')
    getSettings()

    for (let i = 0; i < 4; i++) {
      writeFileSync(file('settings.json.recovered'), JSON.stringify({ temperature: 0.1 }))
      setSettings({ temperature: 0.2 })
    }

    const used = damagedCopies().filter((n) => n.endsWith('-recovered'))
    const damaged = damagedCopies().filter((n) => !n.endsWith('-recovered'))
    expect(used).toHaveLength(3)
    expect(damaged.map((n) => readFileSync(file(n), 'utf8'))).toEqual(['the damaged one'])
  })
})

describe('an old-format settings file read before Windows has opened its key', () => {
  const platform = process.platform
  const electronApp = app as { isPackaged?: boolean }
  const decrypt = vi.mocked(safeStorage.decryptString).getMockImplementation()!

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    delete electronApp.isPackaged
    vi.mocked(app.isReady).mockReturnValue(true)
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
    vi.mocked(safeStorage.decryptString).mockImplementation(decrypt)
  })

  it('is neither judged nor copied aside, and is read once the app is ready', () => {
    const warned = vi.spyOn(mainLog, 'warn')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    electronApp.isPackaged = true // a packaged build seals with safeStorage, not the file keystore
    const sealed = Buffer.concat([
      Buffer.from('ATKENC1\n'),
      safeStorage.encryptString(JSON.stringify({ temperature: 0.55 }))
    ])
    writeFileSync(file(), sealed)
    vi.mocked(app.isReady).mockReturnValue(false)
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false)
    vi.mocked(safeStorage.decryptString).mockImplementation(() => {
      throw new Error('encryption is not available')
    })

    expect(getSettings().temperature).not.toBe(0.55)
    expect(() => setSettings({ onboardingDone: true })).toThrow(/can't read its existing settings file/)

    expect(existsSync(file('settings.json.recovered'))).toBe(false)
    expect(damagedCopies()).toEqual([])
    expect(readFileSync(file())).toEqual(sealed)
    // Nothing is said about the file: every verdict on it is logged under this prefix before anyone is told.
    expect(warned.mock.calls.filter((call) => String(call[0]).startsWith('[store]'))).toEqual([])

    vi.mocked(app.isReady).mockReturnValue(true)
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
    vi.mocked(safeStorage.decryptString).mockImplementation(decrypt)
    expect(getSettings().temperature).toBe(0.55)
  })
})

describe('profile written by a newer version', () => {
  it('is not touched and says to update', () => {
    const newer = JSON.stringify({ settingsSchemaVersion: 9_999, onboardingDone: true })
    writeFileSync(file(), newer)

    getSettings()

    expect(() => setSettings({ onboardingDone: true })).toThrow(/newer version of Métis/)
    expect(readFileSync(file(), 'utf8')).toBe(newer)
    expect(damagedCopies()).toEqual([])
  })
})

describe('a refused key read', () => {
  /** A saved key whose file key is wrong, so the read is refused. Returns how to put the right one back. */
  function refusedKey(): () => void {
    setApiKey('openai', 'fixture-value')
    const keyFile = file('secret-key.bin')
    const good = readFileSync(keyFile)
    writeFileSync(keyFile, Buffer.alloc(31, 1))
    resetSecretKeyCache()
    resetSettingsCacheForTests()
    expect(getApiKey('openai')).toBe('')
    return () => {
      writeFileSync(keyFile, good)
      resetSecretKeyCache()
    }
  }

  it('is kept for about thirty seconds, then tried again', () => {
    vi.useFakeTimers()
    const repair = refusedKey()
    repair()

    expect(getApiKey('openai')).toBe('')
    vi.advanceTimersByTime(31_000)

    expect(getApiKey('openai')).toBe('fixture-value')
    expect(hasApiKey('openai')).toBe(true)
  })

  it('is forgotten as soon as a key is saved', () => {
    const repair = refusedKey()
    repair()

    setApiKey('openai', 'another-value')

    expect(getApiKey('openai')).toBe('another-value')
  })
})
