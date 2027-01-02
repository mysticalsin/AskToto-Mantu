/**
 * On Windows safeStorage seals with a key that Chromium keeps in `Local State` and writes there only some seconds
 * after the first start. A run that ends by force in between leaves a settings file that nothing can ever open.
 * A small marker beside the file says it was sealed while the key was not on disk yet.
 */
import { createHash } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { mainLog } from './logger'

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

/** True when this profile, on this PC, sealed its settings before the key was saved. */
export function sealedBeforeKeySaved(path: string): boolean {
  if (process.platform !== 'win32') return false
  try {
    return readFileSync(markerPath(path), 'utf8') === markerText(path)
  } catch {
    return false
  }
}

function dropMarker(path: string): void {
  try {
    rmSync(markerPath(path), { force: true })
  } catch {
    /* the next save or the next start tries again */
  }
}

/** Called when settings are sealed with safeStorage. Never throws: without a marker the save is as before. */
export function noteSealedSettings(path: string, sealed: Buffer): Buffer {
  if (process.platform !== 'win32') return sealed
  if (keyOnDisk(path)) {
    dropMarker(path)
    return sealed
  }
  try {
    writeFileSync(markerPath(path), markerText(path), { mode: 0o600, flush: true })
  } catch (e) {
    mainLog.warn('[store] could not write the key marker:', e instanceof Error ? e.message : String(e))
  }
  return sealed
}

/** The file opened. With the key on disk too, a later start can open it as well and the marker has no use left.
 *  A key on disk alone proves nothing: after a run that ended early it is the next run's own key. */
export function noteOpenedSettings<T>(path: string, opened: T): T {
  if (sealedBeforeKeySaved(path) && keyOnDisk(path)) dropMarker(path)
  return opened
}
