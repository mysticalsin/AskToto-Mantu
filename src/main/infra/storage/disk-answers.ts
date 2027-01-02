/**
 * disk-answers.ts: questions to the disk that never hold the main process, and what their answers say about the disk.
 *
 * A disk can stop answering for seconds (a weak PC under load, a virus scan, a drive waking up). Whatever asks or writes
 * in the main process meanwhile stops the whole app, so a record that can wait does, until the disk answers again.
 */
import { stat } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const QUICK_ANSWER_MS = 100
/** A disk that is slow all the time gets its records too, and so does one with a file that never answers. */
const MAX_SLOW_ANSWERS = 10
const LONGEST_WAIT_MS = 30_000

let turn: Promise<unknown> = Promise.resolve()
/** Since when the question under way waits. */
let askedAt: number | null = null
let lastWasSlow = false

/** One after another, so a disk that hangs holds one of the few worker threads and not all of them. Null: no such file. */
export function askLater<T>(ask: () => Promise<T>): Promise<T | null> {
  const answer = turn.then(async () => {
    const at = performance.now()
    askedAt = at
    try {
      return await ask()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    } finally {
      lastWasSlow = performance.now() - at >= QUICK_ANSWER_MS
      askedAt = null
    }
  })
  turn = answer.catch(() => undefined)
  return answer
}

/** The last question had to wait, or the one under way has to. The running app asks about once a second (known-files). */
export const diskIsSlow = (): boolean =>
  lastWasSlow || (askedAt !== null && performance.now() - askedAt >= QUICK_ANSWER_MS)

let waiting: Array<() => void> = []

/** Runs `record` once `path` is answered for quickly. All that wait share one question and keep their order. */
export function onceDiskAnswers(path: string, record: () => void): void {
  if (waiting.push(record) === 1) void askUntilQuick(path)
}

async function askUntilQuick(path: string): Promise<void> {
  for (let slow = 0; slow < MAX_SLOW_ANSWERS; slow++) {
    const answer = askLater(() => stat(path)).catch(() => undefined)
    await Promise.race([answer, delay(LONGEST_WAIT_MS, undefined, { ref: false })])
    if (!diskIsSlow()) break
    await delay(1_000, undefined, { ref: false })
  }
  runWaitingRecords()
}

/** Also for the end of the app, when nothing can wait any longer. */
export function runWaitingRecords(): void {
  const records = waiting
  waiting = []
  for (const record of records) record()
}
