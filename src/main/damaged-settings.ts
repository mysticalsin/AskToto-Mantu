/**
 * What happens when settings.json cannot be used and waiting will not help: damaged content is copied aside and
 * replaced from the app's own backup (or fresh), and a newer profile is left alone. Every recovery ends on the
 * protected side. Sign-in and managed policy live outside settings.json, so they hold on a fresh profile.
 */
import { app, safeStorage } from 'electron'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { localDay } from '@shared/brain-decision-labels'
import { DAMAGED_SETTINGS_PREFIX } from '@shared/data-store-settings-rows'
import { CURRENT_SETTINGS_SCHEMA_VERSION, settingsFileVersion } from '@shared/settings-migrations'
import { showOverlayMessageBox } from './lifecycle/overlay-native-dialog'
import { mainLog } from './logger'
import { decryptSecret } from './secrets'
import { rejectUnsupportedSettingsVersion, type SettingsMigrationLog } from './settings-migration-runner'

type Raw = Record<string, unknown>
type Parse = (buf: Buffer) => Raw | null

export interface RecoveryIo {
  parse: Parse
  /** Writes settings.json, encrypted, with the atomic writer. Throws when it cannot. */
  write(raw: Raw): void
  /** The settings company policy provides. */
  policy(): object
}

/** Choices a recovery never takes from an old copy or a default. Nothing is deleted until the person asks again. */
const PROTECTED = {
  contentProtection: true,
  encryptTranscripts: true,
  publishBrainPages: false,
  transcriptRetentionDays: 0
}
const KEPT_COPIES = 3
/** An in-place writer (sync tool, editor) needs a moment to finish; short enough not to be noticed at start. */
const SECOND_LOOK_MS = 150
/** Lets the overlay come up first, so the box is not opened behind it. */
const NOTICE_DELAY_MS = 3_000
const announced = new Set<string>()
let newerProfile = false
let unsaved: { path: string; raw: Raw } | null = null

/** What a recovery that could not reach the disk would have restored: served protected, never saved. */
export const unsavedRecovery = (path: string): Raw | null => (unsaved?.path === path ? { ...unsaved.raw } : null)

export function isSettingsObject(value: unknown): value is Raw {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function announce(message: string, detail: string): void {
  if (announced.has(detail)) return // a refused profile is read again and again
  announced.add(detail)
  const show = async (): Promise<void> => {
    await app.whenReady()
    await new Promise((resolve) => setTimeout(resolve, NOTICE_DELAY_MS).unref?.())
    await showOverlayMessageBox({ type: 'warning', buttons: ['OK'], message, detail })
  }
  show().catch((e) => mainLog.warn('[store] could not show the settings notice:', e instanceof Error ? e.message : e))
}

const reason = (e: unknown): unknown => (e instanceof Error ? e.message : e)

export function pauseForWriter(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SECOND_LOOK_MS)
}

/** The protected side wins over the recovered values; a setting policy provides is left to the policy. */
function protectedSide(raw: Raw, policy: object): Raw {
  const next = { ...raw }
  for (const [key, value] of Object.entries(PROTECTED)) {
    if (key in policy) delete next[key]
    else next[key] = value
  }
  return next
}

interface Backup {
  raw: Raw
  savedAt: number
}

function readBackup(file: string, parse: Parse): Backup | null {
  try {
    const raw = parse(readFileSync(file))
    if (!isSettingsObject(raw)) return null
    const version = settingsFileVersion(raw)
    if (version === null || version > CURRENT_SETTINGS_SCHEMA_VERSION) return null
    return { raw, savedAt: statSync(file).mtimeMs }
  } catch {
    return null // absent or unreadable
  }
}

/** The newest usable copy the app made itself: `.recovered`, then the pre-migration backups. */
function usableBackup(path: string, parse: Parse): Backup | null {
  const prefix = `${basename(path)}.pre-v`
  const version = (name: string): number => Number.parseInt(name.slice(prefix.length), 10) || 0
  const older = readdirSync(dirname(path))
    .filter((name) => name.startsWith(prefix) && name.endsWith('.bak'))
    .sort((a, b) => version(b) - version(a))
  for (const file of [`${path}.recovered`, ...older.map((name) => join(dirname(path), name))]) {
    const backup = readBackup(file, parse)
    if (backup) return backup
  }
  return null
}

const copies = (dir: string): string[] =>
  readdirSync(dir)
    .filter((name) => name.startsWith(DAMAGED_SETTINGS_PREFIX))
    .sort()

/** A dated name no earlier copy holds. */
function copyName(path: string, suffix = ''): string {
  const stamped = join(dirname(path), `${DAMAGED_SETTINGS_PREFIX}${new Date().toISOString().replace(/[:.]/g, '-')}`)
  const taken = new Set(copies(dirname(path)))
  let name = `${stamped}${suffix}`
  for (let n = 2; taken.has(basename(name)); n++) name = `${stamped}-${n}${suffix}`
  return name
}

/** Counted apart: a used copy that was set aside must not push out what is left of a really damaged file. */
function pruneCopies(dir: string): void {
  try {
    const setAside = (name: string): boolean => name.endsWith('-recovered')
    for (const kind of [copies(dir).filter(setAside), copies(dir).filter((name) => !setAside(name))])
      for (const name of kind.slice(0, -KEPT_COPIES)) rmSync(join(dir, name), { force: true })
  } catch (e) {
    mainLog.warn('[store] could not remove an old damaged settings copy:', reason(e))
  }
}

/** Keeps the damaged bytes, once: a replacement that fails is tried again and must not pile up copies. */
function keepCopy(path: string, bytes: Buffer): string {
  const last = copies(dirname(path)).at(-1)
  if (last && readFileSync(join(dirname(path), last)).equals(bytes)) return join(dirname(path), last)
  const name = copyName(path)
  writeFileSync(name, bytes, { mode: 0o600, flag: 'wx' })
  return name
}

/** Once settings.json is good again, `.recovered` is older than it and must never be restored again. */
export function retireRecoveredCopy(path: string): void {
  if (!existsSync(`${path}.recovered`)) return // every save asks
  try {
    renameSync(`${path}.recovered`, copyName(path, '-recovered'))
    pruneCopies(dirname(path))
  } catch (e) {
    mainLog.warn('[store] could not set a used copy aside:', reason(e))
  }
}

function describeAge(savedAt: number): string {
  const day = localDay(new Date(savedAt))
  const days = Math.max(0, (Date.parse(localDay()) - Date.parse(day)) / 86_400_000)
  const age = days === 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`
  return `${age} (${day})`
}

function checkList(backup: Backup | null): string {
  const published = backup?.raw.publishBrainPages === true ? 'Publishing was on. Pages' : 'If publishing was on, pages'
  return `To be safe, hiding from screen share and encryption are on, and publishing and automatic deletion of old meetings are off, unless your organisation sets them. Please check: hiding from screen share, automatic saving, automatic deletion, publishing and the meetings folder. ${published} published earlier are still on disk; Métis did not delete them.`
}

const origin = (backup: Backup | null): string =>
  backup ? `from a backup saved ${describeAge(backup.savedAt)}` : 'to default settings'

/** Puts the protected profile on disk. Nothing is reported as restored unless this returns true. */
function writeRecovered(path: string, raw: Raw, io: RecoveryIo): boolean {
  try {
    io.write(raw)
  } catch (e) {
    mainLog.warn('[store] could not write the recovered settings:', reason(e))
    unsaved = { path, raw }
    return false
  }
  unsaved = null
  retireRecoveredCopy(path)
  return true
}

/**
 * settings.json was read and holds no settings. Its bytes are copied aside first, then it is replaced, so there is
 * never a moment without the file. Returns null (saves stay refused) when either step fails.
 */
export function recoverDamagedSettings(path: string, bytes: Buffer, io: RecoveryIo): Raw | null {
  let kept: string
  let backup: Backup | null = null
  try {
    backup = usableBackup(path, io.parse) // read first: a full disk stops the copy, not this
    kept = keepCopy(path, bytes)
  } catch (e) {
    unsaved = { path, raw: protectedSide(backup?.raw ?? {}, io.policy()) }
    mainLog.warn('[store] settings.json is damaged and could not be copied aside:', reason(e))
    return null
  }
  const next = protectedSide(backup?.raw ?? {}, io.policy())
  if (!writeRecovered(path, next, io)) return null
  pruneCopies(dirname(path))
  mainLog.warn(`[store] settings.json was damaged; kept it as ${kept}`)
  announce(
    'Métis could not read your settings file',
    `The file was damaged. Your settings were ${backup ? 'restored' : 'reset'} ${origin(backup)}. ${checkList(backup)}\nThe old file is here:\n${kept}`
  )
  return next
}

/** No settings.json. With a `.recovered` copy that is a recovery, without one it is a fresh profile. */
export function restoreMissingSettings(path: string, io: RecoveryIo): Raw {
  const backup = readBackup(`${path}.recovered`, io.parse)
  if (!backup) return {}
  const next = protectedSide(backup.raw, io.policy())
  if (writeRecovered(path, next, io)) {
    announce('Your settings file was missing', `Your settings were restored ${origin(backup)}. ${checkList(backup)}`)
  }
  return next
}

/** The file cannot be judged damaged (its key is not proven): it is left as it is and `.recovered` serves. */
export function fallbackSettings(path: string, io: RecoveryIo): Raw | null {
  const backup = readBackup(`${path}.recovered`, io.parse)
  if (!backup) return null
  mainLog.warn(`[store] settings.json was unreadable; using previously recovered settings from ${path}.recovered`)
  announce(
    'Métis could not read your settings file',
    `Métis is using your settings ${origin(backup)}. ${checkList(backup)}`
  )
  return protectedSide(backup.raw, io.policy())
}

/** A profile that starts over because its old encryption cannot be opened here. */
export function freshProtectedSettings(keptAt: string, io: RecoveryIo): Raw {
  announce(
    'Métis could not read your settings file',
    `It was encrypted in a way this version cannot open. Your settings were reset ${origin(null)}. ${checkList(null)}\nThe old file is here:\n${keptAt}`
  )
  return protectedSide({}, io.policy())
}

const UNPROVEN_TTL_MS = 30_000
let unproven: { dir: string; until: number } | null = null
const MARKERS = ['ATKENC1\n', 'ATKENC2\n', 'ATKAES1\n'].map((m) => Buffer.from(m))

/**
 * A marked file that will not decrypt is either cut off or sealed under another key. It counts as damaged only
 * when the current key opens something else this profile sealed; with a missing key nothing opens.
 */
export function keyOpensOwnFiles(dir: string, masterKey: boolean): boolean {
  // Settings are read often and a missing key can cost a blocking Keychain call each try.
  if (unproven?.dir === dir && Date.now() < unproven.until) return false
  const proven = anyOpens(dir, masterKey)
  unproven = proven ? null : { dir, until: Date.now() + UNPROVEN_TTL_MS }
  return proven
}

function anyOpens(dir: string, masterKey: boolean): boolean {
  const opens = (sealed: Buffer): boolean => {
    const marker = MARKERS.find((m) => sealed.subarray(0, m.length).equals(m))
    const body = marker ? sealed.subarray(marker.length) : sealed
    try {
      if (masterKey) decryptSecret(body)
      else safeStorage.decryptString(body)
      return true
    } catch {
      return false
    }
  }
  const sealedNames =
    /^(key-.+\.bin|auth-session\.bin|secret-key\.bin|settings\.json\.(recovered|v1-legacy|pre-v\d+\.bak))$/
  try {
    return readdirSync(dir).some((name) => {
      if (!sealedNames.test(name)) return false
      try {
        return opens(readFileSync(join(dir, name)))
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

/**
 * Last-resort backup: preserve the original UNREADABLE settings buffer verbatim to a single, stable
 * `.recovered` sibling (always overwritten, never timestamped, so repeated failures can't accumulate
 * unbounded files) before the caller serves defaults in fail-closed mode. This is the one chance to save
 * the original bytes for repair. Best-effort: wrapped in try/catch so a write failure here (e.g. disk
 * full) can never block the fail-closed fallback path.
 */
export function preserveUnreadableSettings(path: string, buf: Buffer, reason: string): void {
  const recoveredPath = `${path}.recovered`
  try {
    writeFileSync(recoveredPath, buf, { mode: 0o600 })
  } catch {
    /* best-effort: if even the backup cannot be written, there is nothing more to do here */
  }
  mainLog.warn(`[store] ${reason}; preserved the unreadable settings file to ${recoveredPath}`)
}

/** Keep a legacy V1 file aside once in `settings.json.v1-legacy` (never overwritten); true only if bytes match. */
export function keepLegacyV1Aside(path: string, buf: Buffer): boolean {
  const keptPath = `${path}.v1-legacy`
  try {
    writeFileSync(keptPath, buf, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return false
  }
  try {
    return readFileSync(keptPath).equals(buf)
  } catch {
    return false
  }
}

/** A format written by a newer version: said once, and left alone. */
export function noteNewerProfile(): null {
  newerProfile = true
  announce(
    'This profile was used with a newer version of Métis',
    'Please update Métis. Your settings file has not been changed, and nothing is saved until you update.'
  )
  return null
}

/** `rejectUnsupportedSettingsVersion`, remembering and saying that a newer app wrote the profile. */
export function guardSettingsVersion(raw: Raw | null, log: SettingsMigrationLog): Raw | null {
  const checked = rejectUnsupportedSettingsVersion(raw, log)
  if (raw) newerProfile = false
  if (checked) unsaved = null
  if (raw && !checked && settingsFileVersion(raw) !== null) noteNewerProfile()
  return checked
}

export function refusedSaveMessage(path: string): string {
  if (newerProfile) return "Couldn't save settings. This profile was used with a newer version of Métis, please update."
  return `Couldn't save settings: Métis can't read its existing settings file at ${path}, and saving now would erase everything already saved there. This is usually antivirus, a backup tool, or a synced profile folder holding the file open. Try again in a moment.`
}
