import { DEFAULT_SETTINGS } from '@shared/ipc'
import { describe, expect, it } from 'vitest'
import {
  ADVANCED_OPEN_KEY,
  SHOW_ADMIN_SETTINGS_KEY,
  adminSettingsVisible,
  hasCustomInstructions,
  readSettingsFlag,
  writeSettingsFlag
} from './settings-visibility'

function memoryStorage(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> & {
  data: Record<string, string>
} {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v
    }
  }
}

describe('Settings focus: administrator settings visibility (SETFOCUS AC-4)', () => {
  it('hides administrator settings in a release build until the person switches them on', () => {
    expect(adminSettingsVisible({ devBuild: false, optIn: false })).toBe(false)
    expect(adminSettingsVisible({ devBuild: false, optIn: true })).toBe(true)
  })

  it('shows administrator settings in a development build', () => {
    expect(adminSettingsVisible({ devBuild: true, optIn: false })).toBe(true)
  })

  it('uses two distinct storage keys', () => {
    expect(SHOW_ADMIN_SETTINGS_KEY).not.toBe(ADVANCED_OPEN_KEY)
  })
})

describe('Settings focus: per-device flags', () => {
  it('reads only an explicit "1" as on', () => {
    expect(readSettingsFlag(SHOW_ADMIN_SETTINGS_KEY, memoryStorage({ [SHOW_ADMIN_SETTINGS_KEY]: '1' }))).toBe(true)
    expect(readSettingsFlag(SHOW_ADMIN_SETTINGS_KEY, memoryStorage({ [SHOW_ADMIN_SETTINGS_KEY]: '0' }))).toBe(false)
    // A storage stub that answers every key with the same value must not switch anything on.
    expect(readSettingsFlag(ADVANCED_OPEN_KEY, { getItem: () => 'calendar', setItem: () => undefined })).toBe(false)
    expect(readSettingsFlag(ADVANCED_OPEN_KEY, memoryStorage())).toBe(false)
  })

  it('round-trips a write', () => {
    const storage = memoryStorage()
    writeSettingsFlag(ADVANCED_OPEN_KEY, true, storage)
    expect(storage.data[ADVANCED_OPEN_KEY]).toBe('1')
    expect(readSettingsFlag(ADVANCED_OPEN_KEY, storage)).toBe(true)
    writeSettingsFlag(ADVANCED_OPEN_KEY, false, storage)
    expect(readSettingsFlag(ADVANCED_OPEN_KEY, storage)).toBe(false)
  })

  it('tolerates missing or throwing storage', () => {
    expect(readSettingsFlag(ADVANCED_OPEN_KEY, null)).toBe(false)
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      }
    }
    expect(readSettingsFlag(ADVANCED_OPEN_KEY, throwing)).toBe(false)
    expect(() => writeSettingsFlag(ADVANCED_OPEN_KEY, true, throwing)).not.toThrow()
  })
})

describe('Settings focus: Custom instructions count as set only when they differ from the built-in default', () => {
  it('treats blank and the shipped default as not set, so a release build hides the field (SETFOCUS AC-9)', () => {
    expect(hasCustomInstructions('')).toBe(false)
    expect(hasCustomInstructions('   ')).toBe(false)
    expect(hasCustomInstructions(DEFAULT_SETTINGS.systemPrompt)).toBe(false)
    expect(hasCustomInstructions(`  ${DEFAULT_SETTINGS.systemPrompt}\n`)).toBe(false)
  })

  it('treats any other text as set, so an existing instruction never becomes invisible', () => {
    expect(hasCustomInstructions('Be brief.')).toBe(true)
    expect(hasCustomInstructions(`${DEFAULT_SETTINGS.systemPrompt} Answer in French.`)).toBe(true)
  })
})
