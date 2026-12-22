/**
 * What happens when settings.json cannot be used and waiting will not help: damaged content is kept aside and the
 * profile carries on from the app's own backup (or fresh), and a newer profile is left alone. Both are said once.
 * Sign-in and managed policy live outside settings.json, so they hold on a fresh profile.
 */
import { app } from 'electron'
import { constants, copyFileSync, existsSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { settingsFileVersion } from '@shared/settings-migrations'
import { showOverlayMessageBox } from './lifecycle/overlay-native-dialog'
import { mainLog } from './logger'
import { rejectUnsupportedSettingsVersion, type SettingsMigrationLog } from './settings-migration-runner'

type Raw = Record<string, unknown>
type Parse = (buf: Buffer) => Raw | null

/** Lets the overlay come up first, so the box is not opened behind it. */
const NOTICE_DELAY_MS = 3_000
const announced = new Set<string>()
let newerProfile = false

export function isSettingsObject(value: unknown): value is Raw {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function announce(message: string, detail: string): void {
  if (announced.has(message)) return
  announced.add(message)
  const show = async (): Promise<void> => {
    await app.whenReady()
    await new Promise((resolve) => setTimeout(resolve, NOTICE_DELAY_MS).unref?.())
    await showOverlayMessageBox({ type: 'warning', buttons: ['OK'], message, detail })
  }
  show().catch((e) => mainLog.warn('[store] could not show the settings notice:', e instanceof Error ? e.message : e))
}

/** The newest usable copy the app made itself: `.recovered`, then the pre-migration backups. */
function usableBackup(path: string, parse: Parse): { file: string; raw: Raw } | null {
  const prefix = `${basename(path)}.pre-v`
  const version = (name: string): number => Number.parseInt(name.slice(prefix.length), 10) || 0
  const backups = readdirSync(dirname(path))
    .filter((name) => name.startsWith(prefix) && name.endsWith('.bak'))
    .sort((a, b) => version(b) - version(a))
  for (const file of [`${path}.recovered`, ...backups.map((name) => join(dirname(path), name))]) {
    try {
      const raw = parse(readFileSync(file))
      if (isSettingsObject(raw)) return { file, raw }
    } catch {
      /* absent or unreadable: try the next one */
    }
  }
  return null
}

/**
 * The file was read, and it holds no settings. Its bytes move to a dated sibling that is never overwritten.
 * Returns null (saves stay refused) when the file cannot be moved.
 */
export function replaceDamagedSettings(path: string, parse: Parse): Raw | null {
  const stamped = `${path}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`
  let kept = stamped
  for (let n = 2; existsSync(kept); n++) kept = `${stamped}-${n}`
  try {
    renameSync(path, kept)
  } catch (e) {
    mainLog.warn('[store] settings.json is damaged and could not be moved aside:', e instanceof Error ? e.message : e)
    return null
  }
  let backup: ReturnType<typeof usableBackup> = null
  try {
    backup = usableBackup(path, parse)
    if (backup) copyFileSync(backup.file, path, constants.COPYFILE_EXCL)
  } catch (e) {
    mainLog.warn('[store] could not restore a settings backup:', e instanceof Error ? e.message : e)
  }
  mainLog.warn(`[store] settings.json was damaged; kept it as ${kept}`)
  announce(
    'Métis could not read your settings file',
    `The file was damaged. ${
      backup ? 'Your settings were restored from a backup.' : 'Métis started with default settings.'
    } Please check your settings, including the meetings folder. The old file is here:\n${kept}`
  )
  return backup?.raw ?? {}
}

/** `rejectUnsupportedSettingsVersion`, remembering and saying that a newer app wrote the profile. */
export function guardSettingsVersion(raw: Raw | null, log: SettingsMigrationLog): Raw | null {
  const checked = rejectUnsupportedSettingsVersion(raw, log)
  newerProfile = !!raw && !checked && settingsFileVersion(raw) !== null
  if (newerProfile) {
    announce(
      'This profile was used with a newer version of Métis',
      'Please update Métis. Your settings file has not been changed, and nothing is saved until you update.'
    )
  }
  return checked
}

export function refusedSaveMessage(path: string): string {
  if (newerProfile) return "Couldn't save settings. This profile was used with a newer version of Métis, please update."
  return `Couldn't save settings: Métis can't read its existing settings file at ${path}, and saving now would erase everything already saved there. This is usually antivirus, a backup tool, or a synced profile folder holding the file open. Try again in a moment.`
}
