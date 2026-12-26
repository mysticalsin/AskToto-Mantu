/**
 * win-ax-server.ts: the persistent Windows insertion helper.
 *
 * The one-shot launch (win-ax-helper.ts) paid a PowerShell start and a C# compile for every step, so release-to-text
 * cost about three spawns. This keeps ONE `metis-win-ax.ps1 serve` child alive instead: it compiles once, then answers
 * one request line at a time with the same single JSON line the one-shot form writes, through the generic one-request
 * JSON line host (infra/process/json-line-helper-host.ts).
 *
 * Protocol (stdin, one line per request; stdout, one line per reply, in order):
 *   `ping`                       -> `{"pong":true}` (warm-up: the compile is paid before the first dictation)
 *   `ax-focus-snapshot`          -> the snapshot JSON
 *   `ax-insert <request json>`   -> the insert JSON. The request, dictated text included, is on stdin only, never argv.
 * The child exits when stdin closes (Metis is gone). A timeout, an oversize reply or an exit ends the child and the next
 * request starts a fresh one. An insert is NEVER replayed: after a timeout or exit the answer is null, which the adapter
 * settles as "uncertain". Only the read-only snapshot is retried once, after a child that died between requests.
 * `release` ends the child between two requests, and createWinAxRest uses it to rest the helper during a meeting.
 *
 * NEEDS A REAL WINDOWS RUN: nothing here has been executed against powershell.exe. Run scripts/qa/win-keywatch-check.ps1
 * and the win-ax serve check on a Windows host before trusting it.
 */
import {
  createJsonLineHelperHost,
  type JsonLineHelperHost,
  type JsonLineHelperHostOptions,
  type JsonLineSendResult
} from './infra/process/json-line-helper-host'
import { scheduleTimeout, type TimerDisposer } from './infra/scheduler/timers'
import {
  axInsertRequestBody,
  parseAxFocusSnapshot,
  parseAxInsert,
  type AxFocusSnapshot,
  type AxHelperClient,
  type AxInsertRequest,
  type AxInsertResult
} from './mac-ax-helper'

/** A request line never contains a line break: the request JSON escapes them. */
export function winAxServeLine(command: 'ping' | 'ax-focus-snapshot' | 'ax-insert', body?: string): string {
  if (command !== 'ax-insert') return command
  if (body === undefined || /[\r\n]/.test(body)) throw new Error('ax-insert needs a single-line body')
  return `ax-insert ${body}`
}

export interface WinAxServer extends AxHelperClient {
  /** Starts the child and pays the compile now. Resolves true when it answered. */
  warm(): Promise<boolean>
  /** Ends the child. A later request starts a new one. */
  stop(): void
  /**
   * Ends the child once the requests already queued are answered, never during one: between a paste and its restore
   * the person's clipboard is only in the child's memory. A later request starts a new child.
   */
  release(): void
}

export interface WinAxServerOptions {
  spec: JsonLineHelperHostOptions['spec']
  spawn?: JsonLineHelperHostOptions['spawn']
  /** First snapshot includes the PowerShell start and the one compile. */
  snapshotTimeoutMs: number
  insertTimeoutMs: number
  pingTimeoutMs?: number
}

const PING_TIMEOUT_MS = 20_000

export function createWinAxServer(options: WinAxServerOptions): WinAxServer {
  const host: JsonLineHelperHost = createJsonLineHelperHost({ spec: options.spec, spawn: options.spawn })
  // The host allows one request in flight; the dictation turn can overlap a warm-up, so requests are queued.
  let tail: Promise<unknown> = Promise.resolve()
  const queued = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run)
    tail = next.catch(() => undefined)
    return next
  }
  const reply = (result: JsonLineSendResult): string | null => (result.kind === 'reply' ? result.line : null)
  return {
    warm: () =>
      queued(async () => {
        const result = await host.send(winAxServeLine('ping'), options.pingTimeoutMs ?? PING_TIMEOUT_MS)
        return result.kind === 'reply'
      }),
    snapshot: (): Promise<AxFocusSnapshot | null> =>
      queued(async () => {
        let result = await host.send(winAxServeLine('ax-focus-snapshot'), options.snapshotTimeoutMs)
        if (result.kind === 'exited')
          result = await host.send(winAxServeLine('ax-focus-snapshot'), options.snapshotTimeoutMs)
        const line = reply(result)
        return line === null ? null : parseAxFocusSnapshot(line)
      }),
    insert: (request: AxInsertRequest): Promise<AxInsertResult | null> =>
      queued(async () => {
        const line = reply(
          await host.send(winAxServeLine('ax-insert', axInsertRequestBody(request)), options.insertTimeoutMs)
        )
        return line === null ? null : parseAxInsert(line)
      }),
    stop: () => host.stop(),
    release: () => void queued(async () => host.stop())
  }
}

/** The wait after a meeting: its last words and its save come first. */
export const WIN_AX_REWARM_MS = 8_000

export interface WinAxRestDeps {
  /** Dictation is on. */
  wanted(): boolean
  meetingReserved(): boolean
  warm(): void
  release(): void
  stop(): void
}

/** When the owner's helper runs. It holds about 100 MB and dictation is refused during a meeting, so it rests then. */
export function createWinAxRest(deps: WinAxRestDeps) {
  let cancelRewarm: TimerDisposer | null = null
  let closing = false
  const clearRewarm = (): void => {
    cancelRewarm?.()
    cancelRewarm = null
  }
  // A pending rewarm also holds this back: a settings refresh must not cut the wait after a meeting short.
  const warm = (): void => {
    if (!closing && !cancelRewarm && !deps.meetingReserved() && deps.wanted()) deps.warm()
  }
  return {
    warm,
    reserved(): void {
      clearRewarm()
      deps.release()
    },
    released(): void {
      clearRewarm()
      if (closing) return
      cancelRewarm = scheduleTimeout(() => {
        cancelRewarm = null
        warm()
      }, WIN_AX_REWARM_MS)
    },
    /** The app is quitting: no warm-up any more. The child is not touched, it may be inserting. */
    quitting(): void {
      closing = true
      clearRewarm()
    },
    dispose(): void {
      closing = true
      clearRewarm()
      deps.stop()
    }
  }
}
