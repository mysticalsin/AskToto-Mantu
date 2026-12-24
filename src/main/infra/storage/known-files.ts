/**
 * known-files.ts: what the app knows about the few small files nearly every action asks about (settings, the company
 * policy, the sign-in marks), so that asking never waits for the disk.
 *
 * Settings are read on every timer, pointer move and message from a window, and each reading asked the disk in the
 * main process whether a file had changed: about 20 times a second at rest, 90 in a meeting. A disk that did not
 * answer for a while (a weak PC under load, a virus scan, a drive waking up) stopped the whole app with it.
 *
 * In the running app an answer comes from memory, and once it is a second old the file is looked at again in the
 * background. A change from outside (IT replaces the policy) counts when that look has landed, about a second later;
 * a look without an answer changes nothing, so what was last seen stays in force. Our own writes call
 * forgetKnownFiles and count at once. Before answerFromMemory (start, tests, tools) every question reads the disk.
 */
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { sep } from 'node:path'
import { askLater } from './disk-answers'

export const LOOK_AGAIN_MS = 1_000

interface Known {
  path: string
  value: unknown
  /** When it was last looked at. */
  at: number
  looking: boolean
}

let fromMemory = false
const known = new Map<string, Known>()

/** Main's wiring calls this once, before the first window. */
export function answerFromMemory(): void {
  fromMemory = true
}

export const answersFromMemory = (): boolean => fromMemory

/** After a write or removal by the app itself: the next question about this file, or a file in this folder, reads it. */
export function forgetKnownFiles(path: string): void {
  for (const [name, entry] of known) if (entry.path === path || entry.path.startsWith(path + sep)) known.delete(name)
}

/**
 * What is known about the file at `path`; `what` names the question, since one file can be asked about in two ways.
 * `now` reads the disk at once, for the first question. `later` answers the same without holding the main process and
 * rejects while it cannot tell.
 */
export function knownFile<T>(what: string, path: string, now: () => T, later: () => Promise<T>): T {
  if (!fromMemory) return now()
  const name = `${what} ${path}`
  let entry = known.get(name)
  if (!entry) {
    entry = { path, value: now(), at: performance.now(), looking: false }
    known.set(name, entry)
  } else if (!entry.looking && performance.now() - entry.at >= LOOK_AGAIN_MS) {
    void lookAgain(entry, later)
  }
  return entry.value as T
}

/** An entry that was forgotten meanwhile is in nobody's hands any more, so a late answer cannot undo our own write. */
async function lookAgain(entry: Known, later: () => Promise<unknown>): Promise<void> {
  entry.looking = true
  try {
    entry.value = await later()
  } catch {
    /* no answer: what was last seen stays */
  }
  entry.at = performance.now()
  entry.looking = false
}

/** Null: no such file. */
export const statLater = (path: string) => askLater(() => stat(path))
export const textLater = (path: string) => askLater(() => readFile(path, 'utf8'))

/** Is there anything at `path`? */
export const knownToExist = (path: string): boolean =>
  knownFile(
    'mark',
    path,
    () => existsSync(path),
    async () => (await statLater(path)) !== null
  )
