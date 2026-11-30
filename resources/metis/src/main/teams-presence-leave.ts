import { join } from 'node:path'
import { subscribeBeforeQuit, subscribeWillQuit, type QuitListenerTarget } from './lifecycle/quit-listeners'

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
  let unansweredGen = -1
  let joinTask: Promise<boolean> | null = null
  let chain: Promise<void> = Promise.resolve()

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
    body: (PresenceMeeting & { requestId: string }) | PresenceSession,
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
    if (FINISHED.has(state)) await clear(orphan)
    else if (!active) await persist(orphan)
  }

  async function runJoin(target: ServiceTarget, gen: number): Promise<boolean> {
    const authorizationPromise = bearer(target.scope)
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
    await loadIdle()
    if (gen !== joinGen) return false
    replacedThread = found.threadId
    const requestId = deps.randomId()
    if (!GUID.test(requestId)) return false
    const session = { threadId: found.threadId, requestId }
    if (!active) await persist(session)
    unansweredGen = gen
    const state = await post(target, 'join', { ...found, requestId }, session, gen, authorization)
    if (state !== '' && unansweredGen === gen) unansweredGen = -1
    const accepted = ACCEPTED.has(state)
    if (state !== '' && !accepted) await clear(session)
    if (gen !== joinGen || stopWanted) {
      if (accepted && stopWanted && gen === joinGen) {
        settledLeave = session.requestId
        const leaveState = await post(target, 'leave', session, session, gen, authorization)
        if (FINISHED.has(leaveState)) {
          if (active?.requestId === session.requestId) await clear(session)
        } else if (!active) await persist(session)
      } else if (accepted) await rememberOrphan(session)
      return false
    }
    if (!accepted) return false
    if (handedOff && handedOff.threadId !== session.threadId) {
      await settleHandoff(target, session, gen, authorization)
    } else handedOff = null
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

  function beginJoin(): void {
    const raw = deps.config()
    const target = configured(raw)
    joinGen += 1
    const gen = joinGen
    stopWanted = false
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
          if (FINISHED.has(state)) await clear(orphan)
          else if (!active) await persist(orphan)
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

  async function finishLeave(session: PresenceSession, gen: number, authorization: string): Promise<void> {
    if (joinGen !== gen && skipStale(session, gen)) return
    const target = configured(deps.config())
    if (!target) return
    const state = await post(target, 'leave', session, session, gen, authorization)
    if (FINISHED.has(state) && active?.requestId === session.requestId) await clear(session)
  }

  async function leaveOnce(gen: number, waitMs: number): Promise<void> {
    const target = configured(deps.config())
    const authorization = target ? bearer(target.scope) : Promise.resolve('')
    settledLeave = ''
    await loadIdle()
    if (joinGen === gen) {
      stopWanted = true
      if (joinTask) {
        try {
          const joined = await withBound(joinTask, waitMs)
          if (joined === undefined && joinRunning) return
        } catch {
          /* the join handles its own leave */
        }
      }
      if (unansweredGen === gen) return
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
    if (unansweredGen === gen) return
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

  const leaveBound = (waitMs: number): Promise<void> => {
    const gen = joinGen
    return enqueue(() => leaveOnce(gen, waitMs), waitMs)
  }

  return {
    beginJoin,
    heldThisListen: async () => {
      const task = joinTask
      if (!task) return false
      return (await withBound(task, attemptMs)) === true
    },
    leaveForStop: () => leaveBound(attemptMs),
    leaveForQuit: () => leaveBound(attemptMs),
    leaveForSignOut: () => leaveBound(quitWaitMs),
    leaveStale: () => leaveBound(attemptMs),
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
