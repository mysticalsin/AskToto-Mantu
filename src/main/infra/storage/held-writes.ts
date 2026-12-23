/**
 * Settings, keys and sign-in files that Windows will not let be replaced yet (antivirus or a sync client holds
 * the file). The newest bytes stay in memory, readers get them, and the write is repeated with timers and once
 * more at quit. The person is told only when the retries are used up.
 *
 * A held write is dropped when the file changes or disappears meanwhile. Code that removes such a file also
 * calls forgetHeldWrite, for the case where the file was never written at all.
 */
import { app, dialog } from 'electron'
import * as fs from 'node:fs'
import { basename, dirname } from 'node:path'
import { defaultFs, writeFileDurableSync, type DurableWriteFs } from './durable-write'
import { mainLog } from '../../logger'

const HELD_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
// About a minute before the person hears of it, then once a minute.
const RETRY_MS = [100, 200, 400, 800, 1600, 3200, 5000, 10_000, 20_000, 20_000]
const LATE_RETRY_MS = 60_000

type Held = {
  bytes: Buffer
  mode: number
  io: DurableWriteFs | undefined
  seen: string
  tries: number
  timer?: ReturnType<typeof setTimeout>
}
const held = new Map<string, Held>()

const MESSAGE =
  'Another program, such as antivirus or file sync, is holding a Métis file, so a change to your settings, ' +
  'keys or sign-in is not saved to disk yet.'
let report = (_path: string, quitting: boolean): void => {
  // Never fatal: the value is still in memory and the log already names the file.
  try {
    if (quitting) dialog.showErrorBox('Métis could not save a change', MESSAGE)
    else if (app.isReady())
      void dialog.showMessageBox({ type: 'warning', message: MESSAGE, detail: 'Métis keeps trying until you quit.' })
  } catch (error) {
    mainLog.warn('[held-writes] could not show the save failure', error)
  }
}

/** Replace how a final failure is shown. */
export function reportHeldWritesWith(show: (path: string, quitting: boolean) => void): void {
  report = show
}

/** What the file looks like on disk; empty when it is not there. */
function onDisk(path: string): string {
  try {
    const st = fs.statSync(path)
    return `${st.ino}:${st.size}:${st.mtimeMs}`
  } catch {
    return ''
  }
}

/** One write. False when only the final rename was refused because the file is held. */
function tryWrite(path: string, bytes: Buffer, mode: number, io?: DurableWriteFs): boolean {
  let refused: unknown
  const real = io ?? defaultFs()
  try {
    writeFileDurableSync(path, bytes, mode, {
      ...real,
      renameSync: (from, to) => {
        try {
          real.renameSync(from, to)
        } catch (error) {
          refused = error
          throw error
        }
      }
    })
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (error === refused && process.platform === 'win32' && HELD_CODES.has(code)) return false
    throw error
  }
}

function drop(path: string): void {
  clearTimeout(held.get(path)?.timer)
  held.delete(path)
}

/** The held entry, unless something else has since written or removed the file. */
function current(path: string): Held | undefined {
  const entry = held.get(path)
  if (entry && entry.seen !== onDisk(path)) {
    drop(path)
    return undefined
  }
  return entry
}

function schedule(path: string, entry: Held): void {
  entry.timer = setTimeout(() => retry(path), RETRY_MS[entry.tries] ?? LATE_RETRY_MS)
  entry.timer.unref?.()
}

function retry(path: string): void {
  const entry = current(path)
  if (!entry) return
  try {
    // One attempt: a retry must not stop the main thread to wait.
    const once = defaultFs((from, to) => fs.renameSync(from, to))
    if (tryWrite(path, entry.bytes, entry.mode, once)) return drop(path)
  } catch (error) {
    mainLog.warn('[held-writes] retry failed', basename(path), error)
  }
  entry.tries++
  if (entry.tries === RETRY_MS.length) {
    mainLog.warn('[held-writes] still not saved, the file is held by another program:', basename(path))
    report(path, false)
  }
  schedule(path, entry)
}

/**
 * Write `bytes` to `path` durably. Returns false when the file is held: the bytes are then kept and written
 * later. Any other failure throws, as a direct write does.
 */
export function saveKeepingNewest(path: string, bytes: Buffer, mode: number, io?: DurableWriteFs): boolean {
  if (tryWrite(path, bytes, mode, io)) {
    drop(path)
    return true
  }
  drop(path)
  const entry: Held = { bytes, mode, io, seen: onDisk(path), tries: 0 }
  held.set(path, entry)
  schedule(path, entry)
  return false
}

/** The bytes waiting to be written to `path`, which are newer than the file. */
export function heldBytes(path: string): Buffer | undefined {
  return held.size ? current(path)?.bytes : undefined
}

/** Names of the files waiting to be written into `directory`. */
export function heldNamesIn(directory: string): string[] {
  return [...held.keys()].filter((path) => dirname(path) === directory).map((path) => basename(path))
}

/** Never write what is waiting for `path`, or anything at all when no path is given. */
export function forgetHeldWrite(path?: string): void {
  for (const key of path === undefined ? [...held.keys()] : [path]) drop(key)
}

/** At quit: write everything still waiting. Returns the files that could not be written. */
export function flushHeldWrites(): string[] {
  const failed: string[] = []
  for (const path of [...held.keys()]) {
    const entry = current(path)
    if (!entry) continue
    try {
      // The caller's writer waits a moment for the hold to end; at quit that is worth it.
      if (tryWrite(path, entry.bytes, entry.mode, entry.io)) {
        drop(path)
        continue
      }
    } catch (error) {
      mainLog.warn('[held-writes] quit flush failed', basename(path), error)
    }
    failed.push(path)
  }
  if (failed.length) report(failed[0], true)
  return failed
}
