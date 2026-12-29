/**
 * Settings, keys and sign-in files that are not on disk yet. The newest bytes stay in memory, readers get them, and
 * a quit writes them. Two reasons to be here:
 * - `saveNewestLater`: the app goes on while the disk takes its time, a few milliseconds or, on a busy weak PC, seconds.
 * - Windows will not let the file be replaced yet (antivirus or a sync client holds it). The write is repeated with
 *   timers. The person is told only when the retries are used up.
 *
 * A held write is dropped when the file changes or disappears meanwhile. Code that removes such a file also
 * calls forgetHeldWrite, for the case where the file was never written at all.
 */
import { app, dialog } from 'electron'
import * as fs from 'node:fs'
import { basename, dirname } from 'node:path'
import { defaultFs, writeFileDurable, writeFileDurableSync, type DurableWriteFs } from './durable-write'
import { withPathLane } from './path-lane'
import { mainLog } from '../../logger'

const HELD_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
// About a minute before the person hears of it, then once a minute.
const RETRY_MS = [100, 200, 400, 800, 1600, 3200, 5000, 10_000, 20_000, 20_000]
const LATE_RETRY_MS = 60_000
/** A virus scanner lets go within a moment. That long the caller of `saveNewestLater` waits, and the app does not. */
const SHORT_HOLD_MS = [20, 50, 100, 200]

type Held = {
  bytes: Buffer
  mode: number
  io: DurableWriteFs | undefined
  /** What the file looked like when it was refused. Not set while the first write is still under way. */
  seen?: string
  tries: number
  timer?: ReturnType<typeof setTimeout>
  /** What the caller of the newer save hears, which took this one's place before it was written. */
  newer?: Promise<unknown>
  /** An accepted change that another program still keeps off the disk. It counts again when this one fails. */
  refused?: Held
}
const held = new Map<string, Held>()
/** The write of each file that the app does not wait for, while it runs. */
const underWay = new Map<string, { calledOff: boolean }>()
const laterTmp = (path: string): string => `${path}.later.tmp`
/** Set by the flush at quit: nobody comes back for what waits after that. */
let closing = false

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

/** From here on a write under way replaces nothing, so it cannot undo what the caller does next. */
function callOff(path: string): void {
  const write = underWay.get(path)
  if (!write) return
  write.calledOff = true
  try {
    // Its rename may already be with the system. It has happened by now, or it finds nothing to rename.
    defaultFs().unlinkSync(laterTmp(path))
  } catch {
    /* Not written yet, or already in place. */
  }
}

/** The held entry, unless something else has since written or removed the file. */
function current(path: string): Held | undefined {
  const entry = held.get(path)
  if (entry?.seen !== undefined && entry.seen !== onDisk(path)) {
    drop(path)
    return undefined
  }
  return entry
}

function schedule(path: string, entry: Held): void {
  entry.timer = setTimeout(() => retry(path), RETRY_MS[entry.tries] ?? LATE_RETRY_MS)
  entry.timer.unref?.()
}

/** Keeps a refused change and tries it again later. */
function keep(path: string, entry: Held): void {
  held.set(path, entry)
  schedule(path, entry)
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
  callOff(path)
  if (tryWrite(path, bytes, mode, io)) {
    drop(path)
    return true
  }
  drop(path)
  keep(path, { bytes, mode, io, seen: onDisk(path), tries: 0 })
  return false
}

/** Writes `entry` unless something else took its place: undefined then. False when another program holds the file. */
async function writeLater(path: string, entry: Held): Promise<boolean | undefined> {
  let refusals = 0
  while (held.get(path) === entry) {
    const write = { calledOff: false }
    underWay.set(path, write)
    try {
      if (await writeFileDurable(path, laterTmp(path), entry.bytes, entry.mode, () => !write.calledOff)) {
        if (held.get(path) === entry) drop(path)
        return true
      }
    } catch (error) {
      // Called off, or newer bytes wait: the loop decides. A save that called this one off may have failed itself.
      if (write.calledOff || held.get(path) !== entry) continue
      const { code = '', syscall } = error as NodeJS.ErrnoException
      if (process.platform !== 'win32' || syscall !== 'rename' || !HELD_CODES.has(code)) {
        drop(path)
        if (entry.refused) keep(path, entry.refused)
        throw error
      }
      if (refusals === SHORT_HOLD_MS.length) {
        entry.seen = onDisk(path)
        keep(path, entry)
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, SHORT_HOLD_MS[refusals++]))
    } finally {
      underWay.delete(path)
    }
  }
  return undefined
}

/**
 * `saveKeepingNewest` for a running app: only the caller waits for the disk. Readers get the bytes at once, and of
 * several changes made meanwhile only the newest is written: the callers of the others hear its `result`.
 * `result` gets true when the bytes are on disk, false when another program holds the file, and undefined when
 * something else took their place: a save that waits, a quit, a removal. Rejects when they cannot be written: readers
 * get what was there before.
 */
export function saveNewestLater<T>(
  path: string,
  bytes: Buffer,
  mode: number,
  result: (onDisk: boolean | undefined) => T
): Promise<T> {
  if (closing) return new Promise<boolean>((done) => done(saveKeepingNewest(path, bytes, mode))).then(result)
  const before = held.get(path)
  drop(path)
  const refused = before?.seen === undefined ? before?.refused : before
  const entry: Held = { bytes, mode, io: undefined, tries: 0, refused }
  held.set(path, entry)
  // One write of a file at a time.
  const saved = withPathLane(laterTmp(path), () => writeLater(path, entry)).then((onDisk) =>
    onDisk === undefined && entry.newer ? (entry.newer as Promise<T>) : result(onDisk)
  )
  if (before) before.newer = saved
  return saved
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
  for (const key of path === undefined ? [...held.keys()] : [path]) {
    callOff(key)
    drop(key)
  }
}

/** At quit: write everything still waiting. Returns the files that could not be written. */
export function flushHeldWrites(): string[] {
  closing = true
  const failed: string[] = []
  for (const path of [...held.keys()]) {
    const entry = current(path)
    if (!entry) continue
    callOff(path)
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
