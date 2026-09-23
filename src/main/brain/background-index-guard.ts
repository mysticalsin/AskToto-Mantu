import { readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { BrainIndexSchema } from '@shared/brain'
import { decodeSavedResult } from '../transcripts'

type GuardOps = {
  read?: (path: string, signal: AbortSignal) => Promise<Buffer>
  stat?: (path: string) => Promise<{ isDirectory(): boolean }>
  timeoutMs?: number
}

const READ_TIMEOUT_MS = 2_000
const pendingOsWork = new Map<string, Promise<unknown>>()

/** Never start a second File Provider request while an aborted read is still stuck in the OS. */
async function boundedOsWork<T>(key: string, start: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  if (pendingOsWork.has(key)) throw new Error('Brain index filesystem request is still pending')
  const controller = new AbortController()
  const work = start(controller.signal)
  pendingOsWork.set(key, work)
  void work.then(
    () => { if (pendingOsWork.get(key) === work) pendingOsWork.delete(key) },
    () => { if (pendingOsWork.get(key) === work) pendingOsWork.delete(key) }
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('Brain index filesystem request timed out'))
        }, timeoutMs)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Hydrate and validate the saved index without blocking Electron's main thread. A missing index is
 * first-run state only when its meetings folder is actually available; every other failure skips the
 * background pass without mutating the user's files. The later synchronous Brain scan is still a
 * separate TOCTOU risk, so this is a targeted guard, not general cloud-filesystem isolation.
 */
export async function preflightBackgroundBrainIndex(path: string, ops: GuardOps = {}): Promise<boolean> {
  const timeoutMs = ops.timeoutMs ?? READ_TIMEOUT_MS
  try {
    const bytes = await boundedOsWork(path, (signal) =>
      ops.read ? ops.read(path, signal) : readFile(path, { signal }), timeoutMs)
    const decoded = decodeSavedResult(bytes)
    if (!decoded.ok) return false
    try {
      return BrainIndexSchema.safeParse(JSON.parse(decoded.text)).success
    } catch {
      return false
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    try {
      const folder = dirname(dirname(path))
      const folderStat = await boundedOsWork(`${path}:folder`, () =>
        ops.stat ? ops.stat(folder) : stat(folder), timeoutMs)
      return folderStat.isDirectory()
    } catch {
      return false
    }
  }
}

/** The callback contains old synchronous Brain code and must not run until hydration succeeded. */
export async function runIfBackgroundBrainIndexReady(
  path: string,
  onReady: () => void,
  ops: GuardOps = {}
): Promise<boolean> {
  if (!await preflightBackgroundBrainIndex(path, ops)) return false
  onReady()
  return true
}
