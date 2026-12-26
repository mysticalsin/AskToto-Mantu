import type { RecapStatus } from '@shared/recap-status'
import { claimRecap, dropUnclaimedRecaps, type KeptRecap } from './kept-recap'

export function nextMeetingStart(previous: number, now = Date.now()): number {
  return Math.max(now, previous + 1)
}

export function beginOwnedMeetingExit<T>(cancel: (by: 'keep') => T, persist: (snapshot: T) => void): T {
  const snapshot = cancel('keep') // a summary being written runs on; persist claims it before it returns
  persist(snapshot)
  dropUnclaimedRecaps()
  return snapshot
}

export function retireRecapWriteKeys(keys: Set<string>, ownerId: string): void {
  const prefix = `${ownerId}\u0000`
  for (const key of keys) {
    if (key.startsWith(prefix)) keys.delete(key)
  }
}

/** Meeting persistence APIs resolve files by basename inside the configured meetings folder. Normalize
 * only the in-memory ordering identity; callers still pass their original absolute/basename IPC value. */
export function recapFileIdentity(file: string): string {
  const normalized = file.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** Told after a summary write lands, so a screen reading that file can read it again. */
export const recapWritten = new Set<() => void>()

/** Files whose summary is still being written after their meeting was left, and those where it has since landed. */
const owed = new Set<string>()
const landed = new Set<string>()

export function recapOwed(file: string | null | undefined): boolean {
  return !!file && owed.has(recapFileIdentity(file))
}

/** True once after such a summary ended: a screen showing this meeting from before has to read it again. */
export function takeLandedRecap(file: string): boolean {
  return landed.delete(recapFileIdentity(file))
}

export type RecapWriteOutcome<T> =
  | { status: 'current'; value: T }
  | { status: 'current'; error: unknown }
  | { status: 'superseded' }

/**
 * Renderer-session ordering boundary for generated recap writes. Work is serialized per saved file, not
 * globally: a newer generation waits for an already-started older write and therefore lands last. The
 * older promise still settles, but is labelled superseded so its UI continuation cannot paint or release
 * state now owned by the newer run.
 */
export class RecapWriteCoordinator {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly latest = new Map<string, symbol>()
  private readonly writes = new Map<string, number>()

  /** How many writes this file has been asked for. It tells a late writer that somebody wrote since. */
  revision(file: string): number {
    return this.writes.get(recapFileIdentity(file)) ?? 0
  }

  write<T>(file: string, runId: string, operation: () => Promise<T>): Promise<RecapWriteOutcome<T>> {
    const identity = recapFileIdentity(file)
    const token = Symbol(runId)
    this.latest.set(identity, token)
    this.writes.set(identity, this.revision(identity) + 1)
    const before = this.tails.get(identity) ?? Promise.resolve()
    const result = before.then(async (): Promise<RecapWriteOutcome<T>> => {
      try {
        const value = await operation()
        if ((value as { ok?: boolean } | null)?.ok) for (const listener of recapWritten) listener()
        return this.latest.get(identity) === token ? { status: 'current', value } : { status: 'superseded' }
      } catch (error) {
        return this.latest.get(identity) === token ? { status: 'current', error } : { status: 'superseded' }
      }
    })
    const tail = result.then(() => undefined)
    this.tails.set(identity, tail)
    void tail.then(() => {
      if (this.tails.get(identity) === tail) this.tails.delete(identity)
      if (this.latest.get(identity) === token) this.latest.delete(identity)
    })
    return result
  }
}

/** Owner-scoped in-flight gate for transcript creation. Different meetings may overlap during a rapid
 * restart, but a late completion may publish state only while its token still owns the current meeting. */
export class OwnedOperationGate {
  private readonly active = new Map<string, symbol>()

  start(ownerId: string): symbol | null {
    if (this.active.has(ownerId)) return null
    const token = Symbol(ownerId)
    this.active.set(ownerId, token)
    return token
  }

  isActive(ownerId: string): boolean {
    return this.active.has(ownerId)
  }

  mayPublish(ownerId: string, token: symbol, currentOwnerId: string): boolean {
    return ownerId === currentOwnerId && this.active.get(ownerId) === token
  }

  finish(ownerId: string, token: symbol): void {
    if (this.active.get(ownerId) === token) this.active.delete(ownerId)
  }

  async run<T>(
    ownerId: string,
    currentOwnerId: () => string,
    operation: () => Promise<T>
  ): Promise<
    | { status: 'busy' }
    | { status: 'current'; value: T }
    | { status: 'current'; error: unknown }
    | { status: 'stale'; value: T }
    | { status: 'stale'; error: unknown }
  > {
    const token = this.start(ownerId)
    if (!token) return { status: 'busy' }
    try {
      const value = await operation()
      return this.mayPublish(ownerId, token, currentOwnerId())
        ? { status: 'current', value }
        : { status: 'stale', value }
    } catch (error) {
      return this.mayPublish(ownerId, token, currentOwnerId())
        ? { status: 'current', error }
        : { status: 'stale', error }
    } finally {
      this.finish(ownerId, token)
    }
  }
}

export async function persistRecapOnExit<TCreate, TUpdate>(args: {
  action: { runId: string; text: string; recapStatus: RecapStatus } | null
  path: Promise<string | null>
  isPersisted: () => boolean
  markPersisted: () => void
  create: (text: string, recapStatus: RecapStatus | undefined) => Promise<TCreate>
  update: (path: string, text: string, recapStatus: RecapStatus) => Promise<TUpdate>
  coordinator: RecapWriteCoordinator
}): Promise<
  | { kind: 'unchanged'; path: string }
  | { kind: 'updated'; path: string; outcome: RecapWriteOutcome<TUpdate> }
  | { kind: 'created'; value: TCreate }
> {
  // Claimed before the first await: a summary still being written is this meeting's, whatever starts next.
  const rest = args.action ? claimRecap(args.action.runId) : null
  // Whole lines only of what this run wrote, so half a title is never taken for the meeting's title. A run that had
  // written nothing carries the earlier summary instead, which stays whole.
  const given = args.action?.text ?? ''
  const text = rest && given === rest.soFar ? given.slice(0, given.lastIndexOf('\n') + 1) : given
  const path = await args.path
  if (!path) {
    const value = await args.create(text, args.action?.recapStatus)
    if (rest && typeof value === 'string') void writeWhenFinished(args, value, rest)
    return { kind: 'created', value }
  }
  if (!args.action || args.isPersisted()) {
    if (rest) void writeWhenFinished(args, path, rest)
    return { kind: 'unchanged', path }
  }
  args.markPersisted()
  const written = args.coordinator.write(path, args.action.runId, () =>
    args.update(path, text, args.action!.recapStatus)
  )
  if (rest) void writeWhenFinished(args, path, rest)
  return { kind: 'updated', path, outcome: await written }
}

/** The summary that ran on, written into the meeting it belongs to unless that meeting was written since. */
async function writeWhenFinished<TUpdate>(
  args: {
    action: { runId: string } | null
    update: (path: string, text: string, recapStatus: RecapStatus) => Promise<TUpdate>
    coordinator: RecapWriteCoordinator
  },
  path: string,
  rest: KeptRecap
): Promise<void> {
  const seen = args.coordinator.revision(path)
  const identity = recapFileIdentity(path)
  owed.add(identity)
  for (const listener of recapWritten) listener()
  try {
    const { text, complete } = await rest.done
    if (!text.trim() || args.coordinator.revision(path) !== seen) return
    await args.coordinator.write(path, args.action!.runId, () =>
      args.update(path, text, complete ? 'complete' : 'incomplete')
    )
  } finally {
    owed.delete(identity)
    landed.add(identity)
    for (const listener of recapWritten) listener()
  }
}
