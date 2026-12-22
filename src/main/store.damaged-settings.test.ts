/**
 * A damaged settings.json must not lock the app for good, a newer profile must be left alone with its own message,
 * and a refused key read must not be remembered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { getApiKey, getSettings, hasApiKey, resetSettingsCacheForTests, setApiKey, setSettings } from './store'
import { resetSecretKeyCache } from './secrets'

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
  rmSync(userData, { recursive: true, force: true })
})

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

    await vi.waitFor(() => expect(shown).toHaveBeenCalledTimes(1), { timeout: 8_000 })
    expect(shown.mock.calls[0]?.[0].detail).toContain(file(damagedCopies()[0]))
  }, 10_000)

  it('leaves a file it cannot read in place and still refuses to save', () => {
    mkdirSync(file())

    getSettings()

    expect(() => setSettings({ onboardingDone: true })).toThrow(/can't read its existing settings file/)
    expect(damagedCopies()).toEqual([])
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
  it('is tried again the next time', () => {
    setApiKey('openai', 'fixture-value')
    const keyFile = file('secret-key.bin')
    const good = readFileSync(keyFile)
    const sealed = readFileSync(file('key-openai.bin'))
    setApiKey('openai', '')
    writeFileSync(file('key-openai.bin'), sealed)
    writeFileSync(keyFile, Buffer.alloc(31, 1))
    resetSecretKeyCache()
    expect(getApiKey('openai')).toBe('')

    writeFileSync(keyFile, good)
    resetSecretKeyCache()

    expect(getApiKey('openai')).toBe('fixture-value')
    expect(hasApiKey('openai')).toBe(true)
  })
})
