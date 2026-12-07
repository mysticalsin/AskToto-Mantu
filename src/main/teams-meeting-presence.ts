import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ACCEPTED_JOIN_STATES,
  CONFIRMED_LEAVE_STATES,
  PresenceJoinRequestSchema,
  PresenceJoinResponseSchema,
  PresenceLeaveRequestSchema,
  PresenceLeaveResponseSchema,
  normalizePresenceBaseUrl
} from '@shared/teams-presence-contract'
import { getGraphToken } from './auth'
import { writeJsonAtomic } from './features/connectors/account-store'
import { mainLog } from './logger'
import { getSettings } from './store'

const PRESENCE_JOIN_PATH = '/v1/presence/join'
const PRESENCE_LEAVE_PATH = '/v1/presence/leave'
const ACTIVE_SESSION_FILE = 'teams-presence-active.json'
const DEFAULT_BOUND_MS = 15_000
const DEFAULT_EXIT_BOUND_MS = 1_500

export interface TeamsPresenceSettingsSlice {
  teamsChatNotice?: boolean
  teamsPresenceJoin?: boolean
  teamsPresenceUrl?: string
  teamsPresenceScope?: string
}

export interface TeamsPresenceMeeting {
  threadId: string
  joinWebUrl: string
}

export interface PersistedPresenceSession {
  threadId: string
  requestId: string
  baseUrl: string
  scope: string
  joinedAt: number
}

export type TeamsPresenceStartOutcome =
  | { status: 'off' }
  | { status: 'joined'; state: 'announced' | 'already' | 'joining' }
  | { status: 'already-joined' }
  | { status: 'cancelled' }
  | { status: 'pending-leave-blocked' }
  | { status: 'fallback'; reason: string }

export interface TeamsPresenceDeps {
  getToken: (scopes: string[]) => Promise<string | null>
  fetch: typeof fetch
  userDataDir: () => string
  now: () => number
  randomId: () => string
  log: (message: string) => void
  boundMs?: number
  exitBoundMs?: number
}

function defaultUserDataDir(): string {
  const { app } = require('electron') as typeof import('electron')
  return app.getPath('userData')
}

const defaultDeps: TeamsPresenceDeps = {
  getToken: async (scopes) => {
    try {
      return await getGraphToken(scopes)
    } catch {
      return null
    }
  },
  fetch: (input, init) => fetch(input, init),
  userDataDir: defaultUserDataDir,
  now: () => Date.now(),
  randomId: () => randomUUID(),
  log: (message) => mainLog.info(message)
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}

function parsePersisted(raw: string): PersistedPresenceSession | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return null
    const baseUrl = typeof parsed.baseUrl === 'string' ? normalizePresenceBaseUrl(parsed.baseUrl) : null
    const scope = typeof parsed.scope === 'string' ? parsed.scope.trim() : ''
    const threadId = typeof parsed.threadId === 'string' ? parsed.threadId : ''
    const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : ''
    const joinedAt = typeof parsed.joinedAt === 'number' && Number.isFinite(parsed.joinedAt) ? parsed.joinedAt : 0
    if (!baseUrl || !scope || !threadId || !requestId) return null
    if (!PresenceLeaveRequestSchema.safeParse({ threadId, requestId }).success) return null
    return { threadId, requestId, baseUrl, scope, joinedAt }
  } catch {
    return null
  }
}

export interface TeamsMeetingPresenceController {
  onStart(
    settings: TeamsPresenceSettingsSlice,
    resolveMeeting: () => Promise<TeamsPresenceMeeting | null>
  ): Promise<TeamsPresenceStartOutcome>
  onStop(): Promise<boolean>
  finishExit(exitBoundMs?: number): Promise<boolean>
  recoverCrashedSessionOnBoot(): Promise<boolean>
  cancelPendingJoin(): void
  hasActiveSession(): boolean
}

export function createTeamsMeetingPresence(deps: TeamsPresenceDeps = defaultDeps): TeamsMeetingPresenceController {
  const boundMs = deps.boundMs ?? DEFAULT_BOUND_MS
  const defaultExitMs = deps.exitBoundMs ?? DEFAULT_EXIT_BOUND_MS

  let active: PersistedPresenceSession | null = null
  let joinInFlight = false
  let inFlightJoinPromise: Promise<unknown> | null = null
  let stopWanted = false
  let generation = 0
  let pendingLeavePromise: Promise<boolean> | null = null

  function sessionFilePath(): string {
    return join(deps.userDataDir(), ACTIVE_SESSION_FILE)
  }

  async function readDiskSession(): Promise<PersistedPresenceSession | null> {
    try {
      const raw = await readFile(sessionFilePath(), 'utf8')
      return parsePersisted(raw)
    } catch {
      return null
    }
  }

  async function persistSession(session: PersistedPresenceSession): Promise<void> {
    try {
      await writeJsonAtomic(sessionFilePath(), session)
    } catch {
      deps.log('[teams-presence] session-persist-failed')
    }
  }

  async function clearDiskSessionIfMatches(requestId: string): Promise<void> {
    try {
      const current = await readDiskSession()
      if (current && current.requestId !== requestId) return
      await rm(sessionFilePath(), { force: true })
    } catch {
      /* best-effort cleanup */
    }
  }

  function trackLeave(fn: () => Promise<boolean>): Promise<boolean> {
    const prev = pendingLeavePromise
    const chained = (prev ? prev.catch(() => false) : Promise.resolve(true)).then(fn)
    pendingLeavePromise = chained
    void chained.finally(() => {
      if (pendingLeavePromise === chained) pendingLeavePromise = null
    })
    return chained
  }

  async function postLeave(
    session: PersistedPresenceSession,
    timeoutMs: number,
    isStale?: () => boolean
  ): Promise<'confirmed' | 'no-token' | 'failed' | 'stale'> {
    const deadline = deps.now() + timeoutMs
    const token = await withTimeout(deps.getToken([session.scope]), timeoutMs, null)
    if (isStale?.()) return 'stale'
    if (!token) return 'no-token'
    const payload = { threadId: session.threadId, requestId: deps.randomId() }
    if (!PresenceLeaveRequestSchema.safeParse(payload).success) return 'failed'
    const remainingMs = Math.max(1, deadline - deps.now())
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remainingMs)
    try {
      const res = await deps.fetch(`${session.baseUrl}${PRESENCE_LEAVE_PATH}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
      if (res.status === 404 || res.status === 410) {
        deps.log('[teams-presence] leave_requested:not_joined')
        return 'confirmed'
      }
      if (!res.ok) {
        deps.log(`[teams-presence] leave_failed:http_${res.status}`)
        return 'failed'
      }
      const parsed = PresenceLeaveResponseSchema.safeParse(await res.json().catch(() => null))
      if (parsed.success && CONFIRMED_LEAVE_STATES.has(parsed.data.state)) {
        deps.log(`[teams-presence] leave_requested:${parsed.data.state}`)
        return 'confirmed'
      }
      return 'failed'
    } catch {
      deps.log('[teams-presence] leave_failed:network')
      return 'failed'
    } finally {
      clearTimeout(timer)
    }
  }

  async function drainSession(
    session: PersistedPresenceSession,
    timeoutMs: number,
    expectedGen?: number
  ): Promise<boolean> {
    const isStale = expectedGen === undefined ? undefined : () => expectedGen !== generation
    const outcome = await postLeave(session, timeoutMs, isStale)
    if (outcome === 'stale') return false
    if (outcome === 'confirmed') {
      if (active?.requestId === session.requestId) active = null
      await clearDiskSessionIfMatches(session.requestId)
      return true
    }
    return false
  }

  function cancelPendingJoin(): void {
    generation += 1
    if (joinInFlight) stopWanted = true
  }

  function recoverCrashedSessionOnBoot(): Promise<boolean> {
    return trackLeave(async () => {
      const disk = await readDiskSession()
      if (!disk) return true
      if (active && active.threadId === disk.threadId) return true
      return drainSession(disk, boundMs)
    })
  }

  async function onStart(
    settings: TeamsPresenceSettingsSlice,
    resolveMeeting: () => Promise<TeamsPresenceMeeting | null>
  ): Promise<TeamsPresenceStartOutcome> {
    // Legal minimum: joining the call as a visible participant is always on whenever a presence
    // service is configured, even when the optional chat text notice (`teamsChatNotice`) is turned off.
    const myGen = ++generation
    stopWanted = false

    // Wait for any in-flight prior join (which may be cancelling & draining) AND any in-flight leave BEFORE reading state.
    if (inFlightJoinPromise) {
      const joinedSettled = await withTimeout(
        inFlightJoinPromise.then(() => true, () => true),
        boundMs,
        false
      )
      if (myGen !== generation || stopWanted) return { status: 'cancelled' }
      if (!joinedSettled) return { status: 'pending-leave-blocked' }
    }
    if (pendingLeavePromise) {
      const leftSettled = await withTimeout(pendingLeavePromise, boundMs, false)
      if (myGen !== generation || stopWanted) return { status: 'cancelled' }
      if (!leftSettled) {
        deps.log('[teams-presence] pending_leave_unconfirmed_skip_join')
        return { status: 'pending-leave-blocked' }
      }
    }

    const disk = await readDiskSession()
    if (disk && (!active || active.requestId !== disk.requestId)) {
      const left = await trackLeave(() => drainSession(disk, boundMs))
      if (myGen !== generation || stopWanted) return { status: 'cancelled' }
      if (!left) {
        deps.log('[teams-presence] pending_leave_unconfirmed_skip_join')
        return { status: 'pending-leave-blocked' }
      }
    }

    const baseUrl = normalizePresenceBaseUrl(settings.teamsPresenceUrl)
    const scope = (settings.teamsPresenceScope ?? '').trim()
    if (!baseUrl || !scope) return { status: 'fallback', reason: 'unconfigured' }

    const meeting = await withTimeout(resolveMeeting(), boundMs, null)
    if (myGen !== generation || stopWanted) return { status: 'cancelled' }
    if (!meeting) return { status: 'fallback', reason: 'no_meeting' }

    if (active && active.threadId === meeting.threadId) {
      return { status: 'already-joined' }
    }

    const requestId = deps.randomId()
    const payload = { threadId: meeting.threadId, joinWebUrl: meeting.joinWebUrl, requestId }
    if (!PresenceJoinRequestSchema.safeParse(payload).success) {
      deps.log('[teams-presence] fallback:invalid_meeting')
      return { status: 'fallback', reason: 'invalid_meeting' }
    }

    joinInFlight = true
    let joinWork!: Promise<TeamsPresenceStartOutcome>
    joinWork = (async (): Promise<TeamsPresenceStartOutcome> => {
      try {
        const token = await withTimeout(deps.getToken([scope]), boundMs, null)
        if (myGen !== generation || stopWanted) return { status: 'cancelled' }
        if (!token) {
          deps.log('[teams-presence] fallback:no_token')
          return { status: 'fallback', reason: 'no_token' }
        }

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), boundMs)
        let res: Response
        try {
          res = await deps.fetch(`${baseUrl}${PRESENCE_JOIN_PATH}`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload),
            signal: controller.signal
          })
        } catch {
          deps.log('[teams-presence] fallback:network')
          return { status: 'fallback', reason: 'network' }
        } finally {
          clearTimeout(timer)
        }

        if (!res.ok) {
          deps.log(`[teams-presence] fallback:http_${res.status}`)
          return { status: 'fallback', reason: `http_${res.status}` }
        }

        const parsed = PresenceJoinResponseSchema.safeParse(await res.json().catch(() => null))
        if (!parsed.success || !ACCEPTED_JOIN_STATES.has(parsed.data.state)) {
          const reason = parsed.success ? parsed.data.state : 'bad_response'
          deps.log(`[teams-presence] fallback:${reason}`)
          return { status: 'fallback', reason }
        }

        // Another Mantu colleague's Métis is already in this call: join as a passive shared listener without
        // persisting a host leave file or posting a duplicate bot/card, so 5 colleagues never spawn 5 bots.
        if (parsed.data.state === 'already') {
          deps.log('[teams-presence] requested:already_shared')
          return { status: 'joined', state: 'already' }
        }

        const session: PersistedPresenceSession = {
          threadId: meeting.threadId,
          requestId,
          baseUrl,
          scope,
          joinedAt: deps.now()
        }
        await persistSession(session)

        // If Listen stopped, crashed, signed out, or quit while the join response was in flight, never mark active;
        // immediately drain the accepted session via trackLeave so a restarting Listen sees a clean slate.
        if (myGen !== generation || stopWanted) {
          await trackLeave(() => drainSession(session, boundMs))
          return { status: 'cancelled' }
        }

        active = session
        deps.log(`[teams-presence] requested:${parsed.data.state}`)
        return { status: 'joined', state: parsed.data.state as 'announced' | 'already' | 'joining' }
      } finally {
        joinInFlight = false
        if (inFlightJoinPromise === joinWork) inFlightJoinPromise = null
      }
    })()
    inFlightJoinPromise = joinWork
    return joinWork
  }

  function onStop(): Promise<boolean> {
    cancelPendingJoin()
    return trackLeave(async () => {
      const target = active ?? (await readDiskSession())
      if (!target) return true
      return drainSession(target, boundMs)
    })
  }

  function finishExit(exitBoundMs = defaultExitMs): Promise<boolean> {
    cancelPendingJoin()
    const run = trackLeave(async () => {
      const target = active ?? (await readDiskSession())
      if (!target) return true
      return drainSession(target, exitBoundMs)
    })
    return withTimeout(run, exitBoundMs, false)
  }

  return {
    onStart,
    onStop,
    finishExit,
    recoverCrashedSessionOnBoot,
    cancelPendingJoin,
    hasActiveSession: () => active !== null
  }
}

export const teamsMeetingPresence = createTeamsMeetingPresence()

/** Convenience helper used by teams-meeting-notice.ts so production Listen tries presence join before chat card. */
export async function tryTeamsPresenceJoin(
  enabled: boolean,
  resolveMeeting: () => Promise<TeamsPresenceMeeting | null>
): Promise<TeamsPresenceStartOutcome> {
  if (enabled !== true) return { status: 'off' }
  return teamsMeetingPresence.onStart(getSettings(), resolveMeeting)
}
