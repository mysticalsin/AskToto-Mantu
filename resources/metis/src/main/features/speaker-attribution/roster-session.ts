/**
 * Desktop roster feed. Names stay in memory for the Listen session.
 *
 * Assumed teams-join-2 hooks: after an accepted join, call `start` with the same
 * request id, presence base URL and user token. Call `stop` when Listen stops.
 * Roster and meeting-window reads both call `attributeWindowSpeaker`. A meeting-window
 * read passes `source: 'meeting-ui'`. Two agreeing reads from distinct speech windows
 * bind the display name. While the Teams bot roster is present, that name has to be
 * one of those candidates. The cluster key stays "Speaker n". `labelVoiceCluster`
 * returns the display label.
 */
import { audit as reportRoster } from './roster-audit'
import { startTeamsRosterPoll } from '../../infra/scheduler/teams-roster-poll'
import { cleanRosterDisplayName } from '@shared/speaker-attribution/roster-names'
import {
  clearTeamsRosterBindings,
  replaceRosterCandidates,
  LIVE_ROSTER_SESSION
} from './roster-bindings'

export {
  attributeWindowSpeaker,
  clearTeamsRosterBindings,
  keyedRosterSession,
  labelVoiceCluster,
  LIVE_ROSTER_SESSION,
  noteRosterCorrection,
  remapRosterBindings,
  replaceRosterCandidates,
  resetTeamsRosterSession,
  teamsRosterCandidates
} from './roster-bindings'

const POLL_MS = 2_000

export interface TeamsRosterFetchInit {
  method: 'GET'
  headers: { Authorization: string; Accept: string }
  signal: AbortSignal
}

export type TeamsRosterFetch = (
  url: string,
  init: TeamsRosterFetchInit
) => Promise<{ status: number; body: unknown }>

export interface TeamsRosterFeedDeps {
  fetchImpl: TeamsRosterFetch
  /** Observer for the count. The feed also writes the audit event; do not call auditLog here. */
  audit: (event: 'teams.presence.roster', detail: { count: number }) => void
  log: (entry: { evt: 'teams.presence.roster'; count: number }) => void
  schedule?: (tick: () => void, everyMs: number) => () => void
  timeoutMs?: number
  /** When false, start does not arm a poll. Production omits it and polls. */
  poll?: boolean
}

export interface TeamsRosterFeed {
  start(input: { requestId: string; baseUrl: string; token: string }): void
  stop(): void
  pullOnce(): Promise<'applied' | 'ignored' | 'ended' | 'refused' | 'stale'>
  candidates(): readonly string[]
}

interface FeedTarget {
  requestId: string
  baseUrl: string
  token: string
}

export function createTeamsRosterFeed(deps: TeamsRosterFeedDeps): TeamsRosterFeed {
  const { fetchImpl, audit, log, schedule } = deps
  const timeoutMs = deps.timeoutMs ?? 5_000
  const poll = deps.poll !== false
  let generation = 0
  let stopPoll: (() => void) | null = null
  let abort = new AbortController()
  let own: string[] = []
  let flight = 0
  let flightTicket = 0
  let current: FeedTarget = { requestId: '', baseUrl: '', token: '' }

  const publish = (names: string[]): void => {
    own = [...names]
    replaceRosterCandidates(names)
  }

  const emit = (count: number): void => {
    audit('teams.presence.roster', { count })
    reportRoster(count)
    log({ evt: 'teams.presence.roster', count })
  }

  const pullOnce = async (): Promise<'applied' | 'ignored' | 'ended' | 'refused' | 'stale'> => {
    const gen = generation
    const target = current
    const url = rosterUrl(target.baseUrl, target.requestId)
    if (!url) return 'refused'
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), abort.signal])
    let response: { status: number; body: unknown }
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${target.token}`, Accept: 'application/json' },
        signal
      })
    } catch {
      if (gen !== generation) return 'stale'
      return 'refused'
    }
    if (gen !== generation) return 'stale'
    if (response.status !== 200) return 'refused'
    const parsed = parseRosterBody(response.body, target.requestId)
    if (!parsed) return 'ignored'
    if (parsed.ended) {
      publish([])
      clearTeamsRosterBindings(LIVE_ROSTER_SESSION)
      emit(0)
      return 'ended'
    }
    const changed = own.length !== parsed.names.length || own.some((name, index) => name !== parsed.names[index])
    publish(parsed.names)
    if (changed) emit(parsed.names.length)
    return 'applied'
  }

  return {
    start(input) {
      const next = { requestId: input.requestId, baseUrl: input.baseUrl, token: input.token }
      const switched =
        current.requestId !== '' &&
        (next.requestId !== current.requestId || next.baseUrl !== current.baseUrl || next.token !== current.token)
      current = next
      if (switched) {
        generation += 1
        abort.abort()
        abort = new AbortController()
        own = []
        replaceRosterCandidates([])
        clearTeamsRosterBindings(LIVE_ROSTER_SESSION)
      }
      if (stopPoll || !poll) return
      const tick = (): void => {
        if (flight !== 0) return
        const ticket = ++flightTicket
        flight = ticket
        void pullOnce().finally(() => {
          if (flight === ticket) flight = 0
        })
      }
      stopPoll = schedule ? schedule(tick, POLL_MS) : startTeamsRosterPoll(tick, POLL_MS)
    },
    stop() {
      generation += 1
      abort.abort()
      abort = new AbortController()
      stopPoll?.()
      stopPoll = null
      flightTicket += 1
      flight = 0
      own = []
      replaceRosterCandidates([])
      clearTeamsRosterBindings(LIVE_ROSTER_SESSION)
    },
    pullOnce,
    candidates: () => [...own]
  }
}

function rosterUrl(base: string, requestId: string): string | null {
  if (!requestId) return null
  let parsed: URL
  try {
    parsed = new URL(base)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  const url = new URL('/v1/presence/roster', `${parsed.origin}/`)
  url.searchParams.set('requestId', requestId)
  return url.toString()
}

function parseRosterBody(body: unknown, requestId: string): { names: string[]; ended: boolean } | null {
  if (!body || typeof body !== 'object') return null
  const record = body as Record<string, unknown>
  if (record.requestId !== requestId) return null
  if (!Array.isArray(record.names)) return null
  const names: string[] = []
  for (const item of record.names) {
    if (typeof item !== 'string') continue
    const cleaned = cleanRosterDisplayName(item)
    if (cleaned) names.push(cleaned)
  }
  return { names, ended: record.ended === true }
}
