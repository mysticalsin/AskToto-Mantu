/**
 * settings-visibility.ts: who sees what in Settings (specs/006-settings-focus).
 *
 * Administrator settings (licence keys, the Operator address, cloud speech ids, Microsoft app ids, local tools) are
 * hidden until the person switches them on in About, or the app runs from source. Two per-device flags live in this
 * renderer's localStorage, like the last viewed pane: every read and write tolerates storage being unavailable.
 */
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { createContext, useContext } from 'react'

export const SHOW_ADMIN_SETTINGS_KEY = 'metis.settings.showAdmin'
export const ADVANCED_OPEN_KEY = 'metis.settings.advancedOpen'

type FlagStorage = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): FlagStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Only an explicit "1" is on, so a missing, foreign or corrupt value leaves the default (off). */
export function readSettingsFlag(key: string, storage: FlagStorage | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(key) === '1'
  } catch {
    return false
  }
}

export function writeSettingsFlag(key: string, on: boolean, storage: FlagStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(key, on ? '1' : '0')
  } catch {
    // Storage full or blocked: the next open uses the default.
  }
}

/**
 * True when someone wrote their own Custom instructions. Blank and the shipped default both mean "use the defaults",
 * the same rule the answer cache uses (`answer-cache-ask.ts`), so a release build hides the field until one is set.
 */
export function hasCustomInstructions(systemPrompt: string): boolean {
  const own = systemPrompt.trim()
  return own !== '' && own !== DEFAULT_SETTINGS.systemPrompt.trim()
}

/** Administrator settings show in development builds, or once the person switches them on. */
export function adminSettingsVisible({ devBuild, optIn }: { devBuild: boolean; optIn: boolean }): boolean {
  return devBuild || optIn
}

/**
 * True when administrator settings are shown. Settings sets it from the rule above; anything rendered outside
 * Settings (a card mounted on its own, a test) sees everything, so hiding is a decision Settings makes once. A new
 * mount of these cards outside Settings that must hide them provides `false`.
 */
export const AdminSettingsContext = createContext(true)

export function useAdminSettings(): boolean {
  return useContext(AdminSettingsContext)
}
