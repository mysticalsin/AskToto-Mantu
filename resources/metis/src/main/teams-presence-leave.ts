import { join } from 'node:path'
import {
  subscribeBeforeQuit,
  subscribeWillQuit,
  type QuitListenerTarget
} from './lifecycle/quit-listeners'

/** On-disk session. The name has no meeting id. The body is thread id and request id only. */
export const TEAMS_PRESENCE_SESSION_FILE = 'teams-presence-session.json'

const THREAD_ID = /^19:[A-Za-z0-9][A-Za-z0-9_-]{0,170}@(thread\.v2|thread\.tacv2|thread\.skype)$/
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ACCEPTED = new Set(['announced', 'already', 'joining'])
const FINISHED = new Set(['left', 'not_joined', 'refused'])

export interface PresenceMeeting {
  threadId: string
  joinWebUrl: string
}

export interface PresenceSession {
  threadId: string
  requestId: string
}

export interface PresenceLeaveIo {
  read(path: string): Promise<string | null>
  write(path: string, text: string): Promise<void>
  remove(path: string): Promise<void>
}

export interface PresenceFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  redirect?: 'error' | 'follow' | 'manual'
  signal?: AbortSignal
}

export interface TeamsPresenceLeaveDeps {
  dir(): string
  config(): { url: string; scope: string; noticeOn: boolean }
  getToken(scope: string): Promise<string | null>
  fetch(url: string, init?: PresenceFetchInit): Promise<Response>
  meeting(): Promise<PresenceMeeting | null>
  randomId(): string
  audit(): void
  io: PresenceLeaveIo
  boundMs?: number
}

export interface TeamsPresenceLeave {
  beginJoin(): void
  heldThisListen(): Promise<boolean>
  leaveForStop(): Promise<void>
  leaveForQuit(): Promise<void>
  leaveForSignOut(): Promise<void>
  leaveStale(): Promise<void>
  hasExitWork(): boolean
}

interface ServiceTarget {
  url: string
  scope: string
}

function configured(raw: { url: string; scope: string }): ServiceTarget | null {
  const url = typeof raw.url === 'string' ? raw.url.trim() : ''
  const scope = typeof raw.scope === 'string' ? raw.scope.trim() : ''
  if (!url || !scope || /\s/.test(scope)) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null
  return { url: url.replace(/\/+$/, ''), scope }
}

function meetingOk(value: PresenceMeeting | null | undefined): value is PresenceMeeting {
  if (!value || !THREAD_ID.test(value.threadId) || value.joinWebUrl.length > 2048) return false
  let parsed: URL
  try {
    parsed = new URL(value.joinWebUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return false
  const host = parsed.hostname
  return host === 'teams.microsoft.com' || host === 'teams.live.com'
}

function parseSession(text: string): PresenceSession | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.some((key) => key !== 'threadId' && key !== 'requestId')) return null
  if (typeof record.threadId !== 'string' || !THREAD_ID.test(record.threadId)) return null
  if (typeof record.requestId !== 'string' || !GUID.test(record.requestId)) return null
  return { threadId: record.threadId, requestId: record.requestId }
}

function withBound<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(undefined)
    }, ms)
    work.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(undefined)
      }
    )
  })
}

async function readState(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { state?: unknown }
    return typeof body.state === 'string' ? body.state : ''
  } catch {
    return ''
  }
}

/** Sign-out returns on this bound. Quit waits for an in-flight join, capped at the attempt budget. */
const QUIT_WAIT_MS = 1_500
/** Calendar lookup and presence HTTP. Matches the meeting notice and the service request budget. */
const ATTEMPT_MS = 15_000

/** Join when configured, and leave on stop, quit, sign-out, or the next launch after a crash. */
export function createTeamsPresenceLeave(deps: TeamsPresenceLeaveDeps): TeamsPresenceLeave {
  const quitWaitMs = deps.boundMs ?? QUIT_WAIT_MS
  const attemptMs = deps.boundMs ?? ATTEMPT_MS
  let active: PresenceSession | null = null
  let joinGen = 0
  let stopWanted = false
  let joinRunning = false
  let replacedThread = ''
  let handedOff: PresenceSession | null = null
  let pending = 0
  let settledLeave = ''
  let diskSession = ''
  let joinUnanswered = false
  let leaveIntent: 'none' | 'hangup' | 'quit' = 'none'
  const postedUnseen = new Set<string>()
  let joinTask: Promise<boolean> | null = null
  let chain: Promise<void> = Promise.resolve()
  let launchLeave: Promise<void> | null = null
  let deferredJoin: Promise<void> | null = null
  let quitArmed = false
  let quitEpoch = 0
  // One token for the Listen waiting on the launch leave. Every stop, lock, sleep, crash, sign-out and quit
  // path cancels it through cancelPendingJoin, and the deferred join checks it before it starts.
  let pendingToken = 0
  let pendingCancelled = false

  const filePath = (): string => join(deps.dir(), TEAMS_PRESENCE_SESSION_FILE)

  async function loadIdle(): Promise<void> {
    if (active) return
    let text: string | null = null
    try {
      text = await deps.io.read(filePath())
    } catch {
      return
    }
    if (text === null) return
    const session = parseSession(text)
    if (!session) {
      try {
        await deps.io.remove(filePath())
      } catch {
        /* a bad file must not block the next leave */
      }
      return
    }
    active = session
    diskSession = session.requestId
  }

  async function persist(session: PresenceSession): Promise<void> {
    active = session
    try {
      const body = JSON.stringify({ threadId: session.threadId, requestId: session.requestId })
      await deps.io.write(filePath(), body)
    } catch {
      /* this process still remembers the session */
    }
  }

  async function clear(session: PresenceSession): Promise<void> {
    if (active?.requestId !== session.requestId) return
    active = null
    postedUnseen.delete(session.requestId)
    try {
      await deps.io.remove(filePath())
    } catch {
      /* the next launch sends leave again */
    }
  }

  function skipStale(session: PresenceSession, gen: number): boolean {
    if (joinGen === gen) return false
    const newer = replacedThread || (active && active.requestId !== session.requestId ? active.threadId : '')
    if (!newer) return true
    return newer === session.threadId
  }

  async function bearer(scope: string): Promise<string> {
    try {
      const token = (await withBound(deps.getToken(scope), attemptMs)) ?? ''
      return token ? `Bearer ${token}` : ''
    } catch {
      return ''
    }
  }

  async function post(
    target: ServiceTarget,
    route: 'join' | 'leave',
    body: PresenceMeeting & { requestId: string } | PresenceSession,
    session: PresenceSession,
    gen: number,
    authorization: string,
    mustSend = false
  ): Promise<string> {
    if (!authorization) return ''
    if (route === 'leave' && !mustSend && skipStale(session, gen)) return ''
    if (route === 'leave') deps.audit()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), attemptMs)
    try {
      const response = await deps.fetch(`${target.url}/v1/presence/${route}`, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal
      })
      return await readState(response)
    } catch {
      return ''
    } finally {
      clearTimeout(timer)
    }
  }

  async function settleHandoff(
    target: ServiceTarget,
    found: { threadId: string } | null,
    gen: number,
    authorization: string
  ): Promise<void> {
    if (gen !== joinGen || !handedOff) return
    const orphan = handedOff
    if (found && found.threadId === orphan.threadId && !stopWanted) {
      handedOff = null
      return
    }
    handedOff = null
    const state = await post(target, 'leave', orphan, orphan, gen, authorization, true)
    if (!FINISHED.has(state) && !active) await persist(orphan)
  }

  async function runJoin(target: ServiceTarget, gen: number): Promise<boolean> {
    if (gen === joinGen) joinUnanswered = false
    const authorizationPromise = bearer(target.scope)
    const requestId = deps.randomId()
    // The crashed session's leave does not depend on the calendar. leaveStale already read it, so no await here.
    // Send it once a token exists, before the lookup.
    if (active && active.requestId === diskSession && active.requestId !== requestId && gen === joinGen) {
      await finishLeave(active, gen, await authorizationPromise)
    }
    let found: PresenceMeeting | null = null
    let gaveUp = false
    const timer = setTimeout(() => {
      gaveUp = true
      if (joinGen === gen) joinRunning = false
    }, attemptMs)
    try {
      const looked = await deps.meeting()
      if (!gaveUp) found = meetingOk(looked) ? looked : null
    } catch {
      found = null
    } finally {
      clearTimeout(timer)
    }
    if (gaveUp || gen !== joinGen) {
      if (gen === joinGen) await settleHandoff(target, null, gen, await authorizationPromise)
      return false
    }
    joinRunning = true
    if (handedOff) await settleHandoff(target, found, gen, await authorizationPromise)
    if (gen !== joinGen || stopWanted || !found) return false
    const authorization = await authorizationPromise
    if (!authorization) return false
    replacedThread = found.threadId
    if (!GUID.test(requestId)) return false
    const session = { threadId: found.threadId, requestId }
    await loadIdle()
    // A session loaded from disk is a pending leave until left, not_joined or refused. Send it before any join,
    // same meeting or not. If it is still unconfirmed the file stays and this Listen does not join.
    if (active && active.requestId !== session.requestId && active.requestId === diskSession) {
      await finishLeave(active, gen, authorization)
      if (active && active.requestId === diskSession) return false
    }
    // Remember this post before it settles.
    if (!active || active.requestId === session.requestId) {
      await persist(session)
      postedUnseen.add(session.requestId)
    }
    const state = await post(target, 'join', { ...found, requestId }, session, gen, authorization)
    const accepted = ACCEPTED.has(state)
    if (gen === joinGen) joinUnanswered = state === ''
    if (accepted) postedUnseen.delete(session.requestId)
    if (!accepted && state !== '' && active?.requestId === session.requestId) await clear(session)
    if (gen !== joinGen || stopWanted) {
      if (accepted && stopWanted && gen === joinGen) await finishLeave(session, gen, authorization)
      else if (!accepted && state === '' && leaveIntent === 'hangup' && gen === joinGen) {
        const stored = active?.requestId === session.requestId ? session : active
        if (stored) await finishLeave(stored, gen, authorization)
      } else if (accepted) await rememberOrphan(session)
      return false
    }
    if (!accepted) return false
    if (handedOff && handedOff.threadId !== session.threadId) {
      await settleHandoff(target, session, gen, authorization)
    } else handedOff = null
    if (active && active.requestId !== session.requestId && postedUnseen.has(active.requestId)) {
      await finishLeave(active, gen, authorization)
    }
    await persist(session)
    return true
  }

  async function rememberOrphan(session: PresenceSession): Promise<void> {
    handedOff = session
    if (joinRunning) return
    const owner = configured(deps.config())
    if (owner && replacedThread !== session.threadId) {
      await settleHandoff(owner, null, joinGen, await bearer(owner.scope))
    } else handedOff = null
  }

  function startJoin(): void {
    const raw = deps.config()
    const target = configured(raw)
    joinGen += 1
    const gen = joinGen
    stopWanted = false
    leaveIntent = 'none'
    replacedThread = ''
    if (!target || raw.noticeOn !== true) {
      const orphan = handedOff
      handedOff = null
      if (orphan && target) {
        joinRunning = true
        let run: Promise<boolean>
        run = (async () => {
          const authorization = await bearer(target.scope)
          const state = await post(target, 'leave', orphan, orphan, gen, authorization, true)
          if (!FINISHED.has(state) && !active) await persist(orphan)
          return false
        })().finally(() => {
          if (joinTask === run) joinRunning = false
        })
        joinTask = run
        return
      }
      joinRunning = false
      joinTask = Promise.resolve(false)
      return
    }
    joinRunning = true
    let run: Promise<boolean>
    run = runJoin(target, gen).finally(() => {
      if (joinTask === run) joinRunning = false
    })
    joinTask = run
  }

  function beginJoin(): void {
    const pendingLaunch = launchLeave
    pendingCancelled = false
    const token = ++pendingToken
    if (!pendingLaunch) {
      startJoin()
      return
    }
    // The crashed session is left before this Listen replaces the file. The wait is the attempt budget.
    let waiting: Promise<void> | null = null
    waiting = withBound(pendingLaunch, attemptMs).then(() => {
      if (quitArmed || token !== pendingToken) return
      startJoin()
    }).finally(() => {
      if (deferredJoin === waiting) deferredJoin = null
    })
    deferredJoin = waiting
  }

  /** Cancels a Listen still waiting on the launch leave. Synchronous, so no await can let it join first. */
  function cancelPendingJoin(): void {
    if (!deferredJoin) return
    pendingToken += 1
    pendingCancelled = true
  }

  async function finishLeave(session: PresenceSession, gen: number, authorization: string): Promise<void> {
    if (settledLeave === session.requestId) return
    if (joinGen !== gen && skipStale(session, gen)) return
    const target = configured(deps.config())
    if (!target) return
    if (!authorization) return // no token yet: the leave was not sent, so it stays pending
    settledLeave = session.requestId
    const state = await post(target, 'leave', session, session, gen, authorization)
    if (!FINISHED.has(state)) {
      if (!active) await persist(session)
      return
    }
    // left, not_joined, and refused clear only after a leave that followed a real join response.
    if (postedUnseen.has(session.requestId)) return
    if (active?.requestId === session.requestId) await clear(session)
  }

  async function leaveOnce(gen: number, waitMs: number, intent: 'hangup' | 'quit'): Promise<void> {
    const target = configured(deps.config())
    const authorization = target ? bearer(target.scope) : Promise.resolve('')
    settledLeave = ''
    await loadIdle()
    if (joinGen === gen) {
      stopWanted = true
      if (intent === 'hangup') leaveIntent = 'hangup'
      else if (leaveIntent !== 'hangup') leaveIntent = 'quit'
      if (joinTask) {
        try {
          const joined = await withBound(joinTask, waitMs)
          if (joined === undefined && joinRunning) return
        } catch {
          /* the join handles its own leave */
        }
      }
      // Quit keeps an unanswered post for the next launch. Stop and sign-out hang it up.
      if (joinUnanswered && leaveIntent !== 'hangup') return
      const covered = settledLeave
      settledLeave = ''
      if (active && active.requestId !== covered) await finishLeave(active, gen, await authorization)
      return
    }
    const previous = active
    if (joinTask) {
      try {
        await withBound(joinTask, waitMs)
      } catch {
        /* the newer join still names its thread */
      }
    }
    if (previous) await finishLeave(previous, gen, await authorization)
  }

  function enqueue(job: () => Promise<void>, waitMs: number): Promise<void> {
    pending += 1
    const run = chain.then(job, job).finally(() => {
      pending -= 1
    })
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return withBound(run, waitMs).then(() => undefined)
  }

  const leaveBound = (waitMs: number, intent: 'hangup' | 'quit'): Promise<void> => {
    const gen = joinGen
    return enqueue(() => leaveOnce(gen, waitMs, intent), waitMs)
  }

  return {
    beginJoin,
    heldThisListen: async () => {
      const waiting = deferredJoin
      if (waiting) await withBound(waiting, attemptMs)
      // A cancelled Listen never joined. The presence claim still covers it, so no chat card is posted for it.
      if (pendingCancelled) return true
      const task = joinTask
      if (!task) return false
      return (await withBound(task, attemptMs)) === true
    },
    leaveForStop: () => {
      cancelPendingJoin()
      return leaveBound(attemptMs, 'hangup')
    },
    leaveForQuit: () => {
      cancelPendingJoin()
      const epoch = ++quitEpoch
      quitArmed = true
      const job = leaveBound(attemptMs, 'quit')
      void job.finally(() => {
        if (quitEpoch === epoch) quitArmed = false
      })
      return job
    },
    leaveForSignOut: () => {
      cancelPendingJoin()
      return leaveBound(quitWaitMs, 'hangup')
    },
    leaveStale: () => {
      const job = leaveBound(attemptMs, 'hangup')
      launchLeave = job
      void job.finally(() => {
        if (launchLeave === job) launchLeave = null
      })
      return job
    },
    hasExitWork: () => active !== null || joinRunning || pending > 0
  }
}

/** before-quit waits for leave when a session is open. will-quit leaves if that wait never ran. */
export function installTeamsPresenceQuit(
  app: QuitListenerTarget & { quit(): void },
  presence: TeamsPresenceLeave
): void {
  let quitting = false
  subscribeBeforeQuit(app, (event) => {
    if (quitting || !presence.hasExitWork()) return
    const job = presence.leaveForQuit()
    if (event.defaultPrevented) return
    quitting = true
    event.preventDefault()
    void job.finally(() => {
      app.quit()
    })
  })
  subscribeWillQuit(app, () => {
    void presence.leaveForQuit()
  })
}

/** Leave while the token still exists, then drop the session even if leave fails. */
export async function leaveBefore(presence: TeamsPresenceLeave, drop: () => void): Promise<void> {
  try {
    await presence.leaveForSignOut()
  } catch {
    /* sign-out still proceeds */
  }
  drop()
}
