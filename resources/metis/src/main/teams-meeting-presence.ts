import { randomUUID } from 'node:crypto'
import { getGraphToken } from './auth'
import { auditTeamsPresence, mainLog } from './logger'
import {
  findThreadId,
  showTeamsNoticeLine,
  TEAMS_NOTICE_BOUND_MS,
  TEAMS_NOTICE_SCOPES,
  teamsChatRecorded,
  teamsChatWasTold,
  tellTeamsMeetingChat,
  type TeamsNoticeDeps
} from './teams-meeting-notice'
import { TEAMS_NOTICE_LINES } from '@shared/teams-chat-notice'
import {
  isHttpsPresenceUrl,
  isPresenceScope,
  isTeamsJoinWebUrl,
  MeetingPhaseSchema,
  PresenceJoinRequestSchema,
  PresenceJoinResponseSchema,
  type PresenceAcceptedState,
  type PresenceFallbackReason
} from '@shared/teams-presence-contract'

/**
 * Listen start asks the presence service to join as Métis. One of {service memo, chat card} per meeting.
 * The call is fire-and-forget and bounded. The join is invisible on this screen: audit only, no overlay line.
 * Connection keys stay empty until an administrator sets them.
 */

/** Quit and sign-out wait this long for a leave, then continue. */
export const TEAMS_PRESENCE_EXIT_MS = 1_500

export interface TeamsPresenceSettings {
  teamsChatNotice?: boolean
  teamsNoticePresence?: boolean
  teamsPresenceUrl?: string
  teamsPresenceScope?: string
}

export interface TeamsPresenceDeps {
  now: () => number
  getToken: (scopes: string[]) => Promise<string | null>
  fetch: typeof fetch
  log: (message: string) => void
  notify?: (line: string) => void
  audit: (
    event: 'teams.presence.requested' | 'teams.presence.fallback' | 'teams.presence.leave_requested',
    detail: { state?: string; reason?: string }
  ) => void
  randomId: () => string
  boundMs: number
  /** Test seam. Production leaves this unset and uses the notice module's userData store. */
  toldDir?: string
}

interface LeaveJob {
  threadId: string
  requestId: string
  baseUrl: string
  scope: string
  generation: number
  /** Bearer the join POST already used. Leave can reuse it when a later token read does not return. */
  bearer: string
}

type PostResult =
  | { kind: 'http'; status: number; body: unknown }
  | { kind: 'timeout' }
  | { kind: 'network' }

function noticeDeps(deps: TeamsPresenceDeps): TeamsNoticeDeps {
  return {
    now: deps.now,
    getToken: deps.getToken,
    fetch: deps.fetch,
    log: deps.log,
    notify: deps.notify,
    ...(deps.toldDir ? { toldDir: deps.toldDir } : {})
  }
}

function serviceRoot(url: string): string {
  return url.replace(/\/+$/, '')
}

function configured(settings: TeamsPresenceSettings): { baseUrl: string; scope: string } | null {
  if (settings.teamsNoticePresence === false) return null
  const baseUrl = settings.teamsPresenceUrl ?? ''
  const scope = settings.teamsPresenceScope ?? ''
  if (baseUrl === '' || scope === '') return null
  if (!isHttpsPresenceUrl(baseUrl) || !isPresenceScope(scope)) return null
  return { baseUrl: serviceRoot(baseUrl), scope }
}

/** A known worker phase may ride along. Any other extra field still fails the strict join schema. */
function bodyForJoin(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const record = body as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(record, 'phase')) return body
  if (!MeetingPhaseSchema.safeParse(record.phase).success) return body
  const rest: Record<string, unknown> = {}
  for (const key of Object.keys(record)) {
    if (key !== 'phase') rest[key] = record[key]
  }
  return rest
}

function classify(
  status: number,
  body: unknown
): { ok: true; state: PresenceAcceptedState } | { ok: false; reason: PresenceFallbackReason } {
  const parsed = PresenceJoinResponseSchema.safeParse(bodyForJoin(body))
  if (!parsed.success) return { ok: false, reason: 'unavailable' }
  const value = parsed.data
  if (status === 200 && (value.state === 'announced' || value.state === 'already')) {
    return { ok: true, state: value.state }
  }
  if (status === 202 && value.state === 'joining') return { ok: true, state: 'joining' }
  if (status === 503 && (value.state === 'disabled' || value.state === 'unavailable')) {
    return { ok: false, reason: value.state }
  }
  if (status === 403 && value.state === 'refused') return { ok: false, reason: value.reason }
  if (status === 409 && value.state === 'busy') return { ok: false, reason: 'busy' }
  if (status === 429 && value.state === 'rate_limited') return { ok: false, reason: 'rate_limited' }
  return { ok: false, reason: 'unavailable' }
}

function say(deps: TeamsPresenceDeps, line: string): void {
  try {
    deps.notify?.(line)
  } catch {
    // A display failure never changes what was sent.
  }
}

function record(
  deps: TeamsPresenceDeps,
  event: 'teams.presence.requested' | 'teams.presence.fallback' | 'teams.presence.leave_requested',
  detail: { state?: string; reason?: string }
): void {
  try {
    deps.audit(event, detail)
  } catch {
    // The audit trail must not block Listen.
  }
}

export interface TeamsPresenceController {
  onStart: (settings: TeamsPresenceSettings) => void
  onStop: () => Promise<void>
  finishExit: (boundMs?: number) => Promise<void>
  hasExitWork: () => boolean
}

export interface TeamsPresenceQuitApp {
  on(event: 'before-quit', listener: (event: { defaultPrevented: boolean; preventDefault(): void }) => void): unknown
  on(event: 'will-quit', listener: () => void): unknown
  quit(): void
}

export function createTeamsMeetingPresence(deps: TeamsPresenceDeps): TeamsPresenceController {
  const handled = new Set<string>()
  const joined = new Set<string>()
  const left = new Set<string>()
  // The chat card is sent at most once per meeting. A failed post does not count as handled.
  const cardOnce = new Set<string>()
  let armed: LeaveJob | null = null
  let running = false
  let stopWanted = false
  let reported = false
  let leaveInflight = 0
  let leaveTail: Promise<void> = Promise.resolve()
  let gate: Promise<void> = Promise.resolve()
  let openGate: (() => void) | null = null
  let generation = 0
  let generationThread = ''
  let leaveAbort: AbortController | null = null
  let leaveThread = ''

  function holdGate(): void {
    if (openGate) return
    gate = new Promise((resolve) => {
      openGate = resolve
    })
  }

  function releaseGate(): void {
    const open = openGate
    openGate = null
    open?.()
  }

  async function tokenWithin(
    scopes: string[]
  ): Promise<{ ok: true; token: string | null } | { ok: false; reason: 'timeout' | 'failed' }> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const pending = deps.getToken(scopes).then(
      (token) => ({ ok: true as const, token }),
      () => ({ ok: false as const, reason: 'failed' as const })
    )
    const timeout = new Promise<{ ok: false; reason: 'timeout' }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), deps.boundMs)
    })
    try {
      return await Promise.race([pending, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function trackLeave(work: Promise<void>): Promise<void> {
    leaveInflight += 1
    const tracked = work.finally(() => {
      leaveInflight -= 1
    })
    leaveTail = tracked
    return tracked
  }

  function noteAccepted(threadId: string): number {
    generation += 1
    generationThread = threadId
    if (leaveAbort && leaveThread === threadId) {
      leaveAbort.abort()
      leaveAbort = null
    }
    return generation
  }

  async function postBounded(
    url: string,
    token: string,
    body: unknown,
    ms: number,
    parent?: AbortSignal
  ): Promise<PostResult> {
    if (parent?.aborted) return { kind: 'network' }
    const controller = new AbortController()
    const onParentAbort = (): void => controller.abort()
    parent?.addEventListener('abort', onParentAbort, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<PostResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve({ kind: 'timeout' })
      }, ms)
    })
    const request = deps
      .fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      .then(async (res) => {
        let parsed: unknown = null
        try {
          parsed = await res.json()
        } catch {
          parsed = null
        }
        return { kind: 'http' as const, status: res.status, body: parsed }
      })
      .catch(() => (controller.signal.aborted ? { kind: 'timeout' as const } : { kind: 'network' as const }))
    try {
      return await Promise.race([request, timeout])
    } finally {
      if (timer) clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    }
  }

  function leaveIsStale(job: LeaveJob): boolean {
    return generationThread === job.threadId && job.generation !== generation
  }

  async function sendLeave(job: LeaveJob, heldToken?: string): Promise<void> {
    // A newer join for this meeting already owns the bot. Do not clear its flags.
    if (!leaveIsStale(job)) {
      handled.delete(job.threadId)
      joined.delete(job.threadId)
    }
    // Accept-after-stop passes the join bearer. An armed stop refetches first, so a newer
    // Listen can still cancel that leave. No token then uses the bearer stored on the job.
    const got = heldToken
      ? { ok: true as const, token: heldToken }
      : await tokenWithin([job.scope])
    // The next Listen may still be joining. Wait for it, then keep its bot if it was accepted.
    if (running && !stopWanted) await gate
    if (leaveIsStale(job)) return
    if (left.has(job.requestId)) return
    const token = (heldToken ?? (got.ok ? got.token : null)) || job.bearer
    if (!token) return
    left.add(job.requestId)
    const controller = new AbortController()
    leaveAbort = controller
    leaveThread = job.threadId
    record(deps, 'teams.presence.leave_requested', {})
    try {
      await postBounded(
        `${job.baseUrl}/v1/presence/leave`,
        token,
        { threadId: job.threadId, requestId: job.requestId },
        deps.boundMs,
        controller.signal
      )
    } catch {
      // Leave is best-effort. Listen has already stopped.
    } finally {
      if (leaveAbort === controller) leaveAbort = null
    }
  }

  async function card(reason: PresenceFallbackReason, threadId: string): Promise<void> {
    reported = true
    // Listen already stopped: do not post, and do not stick the meeting.
    if (stopWanted) return
    record(deps, 'teams.presence.fallback', { reason })
    if (cardOnce.has(threadId)) return
    cardOnce.add(threadId)
    const outcome = await tellTeamsMeetingChat(true, noticeDeps(deps))
    if (outcome === 'posted' || outcome === 'already-told') handled.add(threadId)
  }

  async function attempt(settings: TeamsPresenceSettings, target: { baseUrl: string; scope: string }): Promise<void> {
    reported = false
    const graph = await tokenWithin(TEAMS_NOTICE_SCOPES)
    if (stopWanted) {
      reported = true
      return
    }
    if (!graph.ok && graph.reason === 'failed') throw new Error('token')
    if (!graph.ok) {
      reported = true
      record(deps, 'teams.presence.fallback', { reason: 'timeout' })
      return
    }
    if (!graph.token) {
      reported = true
      record(deps, 'teams.presence.fallback', { reason: 'no_token' })
      say(deps, TEAMS_NOTICE_LINES['no-token'])
      return
    }
    let found: Awaited<ReturnType<typeof findThreadId>>
    try {
      found = await findThreadId(noticeDeps(deps), graph.token, AbortSignal.timeout(TEAMS_NOTICE_BOUND_MS))
    } catch {
      reported = true
      record(deps, 'teams.presence.fallback', { reason: 'network' })
      if (!stopWanted) await tellTeamsMeetingChat(true, noticeDeps(deps))
      return
    }
    if (found === 'no-teams-meeting') {
      reported = true
      say(deps, TEAMS_NOTICE_LINES['no-teams-meeting'])
      return
    }
    if (found === 'no-chat') {
      reported = true
      say(deps, TEAMS_NOTICE_LINES['no-chat'])
      return
    }
    if (handled.has(found.threadId)) {
      reported = true
      if (joined.has(found.threadId) && !stopWanted) {
        record(deps, 'teams.presence.requested', { state: 'already' })
      }
      return
    }
    // A calendar blip, or a card already on disk from an earlier run, blocks the join.
    const told =
      teamsChatWasTold(found.threadId, deps.now()) ||
      (await teamsChatRecorded(found.threadId, noticeDeps(deps), deps.now()))
    if (told) {
      handled.add(found.threadId)
      reported = true
      return
    }
    if (!isTeamsJoinWebUrl(found.joinWebUrl)) {
      await card('unavailable', found.threadId)
      return
    }
    const presenceToken = await tokenWithin([target.scope])
    if (stopWanted) {
      reported = true
      return
    }
    if (!presenceToken.ok && presenceToken.reason === 'failed') throw new Error('token')
    if (!presenceToken.ok) {
      await card('timeout', found.threadId)
      return
    }
    if (!presenceToken.token) {
      await card('no_token', found.threadId)
      return
    }
    const token = presenceToken.token
    const requestId = deps.randomId()
    const payload = { threadId: found.threadId, joinWebUrl: found.joinWebUrl, requestId }
    if (!PresenceJoinRequestSchema.safeParse(payload).success) {
      await card('unavailable', found.threadId)
      return
    }
    const posted = await postBounded(`${target.baseUrl}/v1/presence/join`, token, payload, deps.boundMs)
    const outcome: { ok: true; state: PresenceAcceptedState } | { ok: false; reason: PresenceFallbackReason } =
      posted.kind === 'timeout'
        ? { ok: false, reason: 'timeout' }
        : posted.kind === 'network'
          ? { ok: false, reason: 'network' }
          : classify(posted.status, posted.body)
    if (!outcome.ok) {
      await card(outcome.reason, found.threadId)
      return
    }
    handled.add(found.threadId)
    joined.add(found.threadId)
    cardOnce.delete(found.threadId)
    const job: LeaveJob = {
      threadId: found.threadId,
      requestId,
      baseUrl: target.baseUrl,
      scope: target.scope,
      generation: noteAccepted(found.threadId),
      bearer: token
    }
    // Arm before reading stopWanted so a stop in this turn cannot miss the leave.
    armed = job
    reported = true
    if (stopWanted) {
      const pending = armed
      armed = null
      if (pending) await trackLeave(sendLeave(pending, token))
      return
    }
    record(deps, 'teams.presence.requested', { state: outcome.state })
    deps.log(`[teams-presence] ${outcome.state}`)
  }

  function kickLeave(): Promise<void> {
    stopWanted = true
    const job = armed
    armed = null
    if (!job) return leaveTail
    return trackLeave(sendLeave(job))
  }

  function finishExit(boundMs = TEAMS_PRESENCE_EXIT_MS): Promise<void> {
    const job = armed
    const leave = kickLeave()
    let timer: ReturnType<typeof setTimeout> | undefined
    const ceiling = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        // The refetch has not returned. Leave with the join bearer before this ceiling resolves.
        if (job && !leaveIsStale(job) && !left.has(job.requestId)) void sendLeave(job, job.bearer)
        resolve()
      }, boundMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
    const drained = (async () => {
      await leave
      if (running) await gate
      await leaveTail
    })()
    return Promise.race([drained, ceiling]).finally(() => {
      if (timer) clearTimeout(timer)
    })
  }

  return {
    onStart(settings) {
      if (settings.teamsChatNotice !== true) return
      const target = configured(settings)
      if (!target) {
        void tellTeamsMeetingChat(true, noticeDeps(deps))
        return
      }
      // A new Listen wins over a stop that has not seen the join response yet.
      stopWanted = false
      if (running) return
      running = true
      holdGate()
      void attempt(settings, target)
        .catch(() => {
          if (reported || stopWanted) return undefined
          reported = true
          record(deps, 'teams.presence.fallback', { reason: 'network' })
          return tellTeamsMeetingChat(true, noticeDeps(deps))
        })
        .finally(() => {
          running = false
          releaseGate()
        })
    },
    onStop() {
      return kickLeave()
    },
    finishExit,
    hasExitWork() {
      return running || armed !== null || leaveInflight > 0
    }
  }
}

const defaultDeps: TeamsPresenceDeps = {
  now: () => Date.now(),
  getToken: async (scopes) => {
    try {
      return await getGraphToken(scopes)
    } catch {
      return null
    }
  },
  fetch: (input, init) => fetch(input, init),
  log: (message) => mainLog.info(message),
  notify: showTeamsNoticeLine,
  audit: (event, detail) => auditTeamsPresence(event, detail),
  randomId: () => randomUUID(),
  boundMs: TEAMS_NOTICE_BOUND_MS
}

/** Process-wide presence handler. Listen start and stop call this; they do not wait on it. */
export const teamsMeetingPresence = createTeamsMeetingPresence(defaultDeps)

/** Leave before the caller drops the session token. Bounded inside finishExit. */
export async function leaveTeamsPresenceBefore(dropSession: () => void): Promise<void> {
  await teamsMeetingPresence.finishExit()
  dropSession()
}

/** before-quit waits at most TEAMS_PRESENCE_EXIT_MS; will-quit leaves if that wait never ran. */
export function bindTeamsPresenceQuit<T extends TeamsPresenceQuitApp>(
  app: T,
  presence: TeamsPresenceController = teamsMeetingPresence
): T {
  // After this turn's other quit handlers, so a flush that already held quit resumes it.
  queueMicrotask(() => {
    let releasing = false
    app.on('before-quit', (event) => {
      if (releasing) return
      if (!presence.hasExitWork()) {
        void presence.onStop()
        return
      }
      const leave = presence.finishExit()
      if (event.defaultPrevented) return
      releasing = true
      event.preventDefault()
      void leave.finally(() => app.quit())
    })
    app.on('will-quit', () => {
      void presence.onStop()
    })
  })
  return app
}
