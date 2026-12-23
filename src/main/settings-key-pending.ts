/**
 * On Windows safeStorage seals with a key that Chromium keeps in `Local State` and writes there only some seconds
 * after the first start. A run that ends by force in between leaves a settings file that nothing can ever open.
 * A small marker beside the file says it was sealed while the key was not on disk yet.
 */
import { createHash } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { scheduleTimeout } from './infra/scheduler/timers'
import { mainLog } from './logger'

const LOOK_EVERY_MS = 10_000
const MAX_LOOKS = 12
let looking = false

const markerPath = (path: string): string => `${path}.key-pending`
/** Ties the marker to this PC and profile folder: in a copied profile it says nothing. */
const markerText = (path: string): string => createHash('sha256').update(`${hostname()}\0${path}`).digest('hex')

function keyOnDisk(path: string): boolean {
  try {
    const state = JSON.parse(readFileSync(join(dirname(path), 'Local State'), 'utf8'))
    return typeof state?.os_crypt?.encrypted_key === 'string'
  } catch {
    return false
  }
}

/** Only for a file known to open, or one sealed by this run: its key is then the one on disk. */
export function clearKeyPendingIfSaved<T>(path: string, opened?: T): T | undefined {
  if (!sealedBeforeKeySaved(path) || !keyOnDisk(path)) return opened
  try {
    unlinkSync(markerPath(path))
  } catch (e) {
    mainLog.warn('[store] could not remove the key marker:', e instanceof Error ? e.message : String(e))
  }
  return opened
}

function lookLater(path: string, looks: number): void {
  looking = true
  scheduleTimeout(() => {
    looking = false
    clearKeyPendingIfSaved(path)
    if (looks < MAX_LOOKS && sealedBeforeKeySaved(path)) lookLater(path, looks + 1)
  }, LOOK_EVERY_MS)
}

/** Called when settings are sealed with safeStorage. Never throws: without a marker the save is as before. */
export function noteSealedSettings(path: string, sealed: Buffer): Buffer {
  if (process.platform !== 'win32') return sealed
  if (keyOnDisk(path)) {
    clearKeyPendingIfSaved(path)
    return sealed
  }
  try {
    writeFileSync(markerPath(path), markerText(path), { mode: 0o600, flush: true })
  } catch (e) {
    mainLog.warn('[store] could not write the key marker:', e instanceof Error ? e.message : String(e))
    return sealed
  }
  if (!looking) lookLater(path, 1)
  return sealed
}

/** True when this profile, on this PC, sealed its settings before the key was saved. */
export function sealedBeforeKeySaved(path: string): boolean {
  if (process.platform !== 'win32') return false
  try {
    return readFileSync(markerPath(path), 'utf8') === markerText(path)
  } catch {
    return false
  }
}
