/**
 * In-memory roster for one presence worker.
 *
 * Assumed teams-join-1 hooks: MeetingPresence calls `grant` when a join is accepted,
 * `apply` for each participant notification on the call callback, `end` when the call
 * reaches done or terminated, and `read` for GET /v1/presence/roster after the same
 * user-token check as join. People live only in this object. Call end drops them.
 * A service-hosted media callback has no speaking signal, so none is stored.
 * A resourceData array is the whole roster, including an empty one (delta roster off).
 * A deltaParticipants wrapper is only the change list.
 * `end` clears people. The next read returns ended and drops the call. A closed
 * call does not come back. A call with no notification for twelve hours ends on read.
 */
import { cleanRosterDisplayName } from '../../src/shared/speaker-attribution/roster-names'

export interface RosterLog {
  evt: 'teams.presence.roster'
  present: number
  joined: number
  left: number
  dropped: number
}

export interface RosterRecord {
  displayName: string
  joinedAtMs: number
  leftAtMs: number | null
  role: string | null
}

export interface RosterAccess {
  requestId: string
  oid: string
  tid: string
}

export type RosterRead =
  | {
      status: 200
      body: { requestId: string; names: string[]; count: number; ended: boolean }
    }
  | { status: 403; body: { state: 'refused' } }

export interface RosterTable {
  apply(callId: string, notification: unknown, nowMs: number): void
  grant(callId: string, access: RosterAccess): void
  end(callId: string): void
  read(access: RosterAccess): RosterRead
  records(callId: string): readonly RosterRecord[]
}

interface Person {
  id: string
  displayName: string
  joinedAtMs: number
  leftAtMs: number | null
  role: string | null
  inLobby: boolean
  sequence: number | null
}

interface CallState {
  people: Map<string, Person>
  access: RosterAccess | null
  ended: boolean
  touchedAt: number
}

const ROLE = /^[A-Za-z][A-Za-z ]{0,31}$/
const IDLE_MS = 12 * 60 * 60 * 1000

export function createRosterTable(log: (entry: RosterLog) => void, now: () => number = Date.now): RosterTable {
  const calls = new Map<string, CallState>()
  const closedUntil = new Map<string, number>()

  const closed = (callId: string, nowMs: number): boolean => {
    const at = closedUntil.get(callId)
    if (at === undefined) return false
    if (nowMs - at > IDLE_MS) {
      closedUntil.delete(callId)
      return false
    }
    return true
  }

  const ensure = (callId: string, nowMs: number): CallState => {
    let state = calls.get(callId)
    if (!state) {
      state = { people: new Map(), access: null, ended: false, touchedAt: nowMs }
      calls.set(callId, state)
    }
    return state
  }

  const seal = (callId: string, nowMs: number): void => {
    calls.delete(callId)
    closedUntil.set(callId, nowMs)
  }

  const writeLog = (state: CallState, dropped: number): void => {
    let joined = 0
    let left = 0
    let present = 0
    for (const person of state.people.values()) {
      joined += 1
      if (person.leftAtMs !== null) left += 1
      else if (!person.inLobby) present += 1
    }
    log({ evt: 'teams.presence.roster', present, joined, left, dropped })
  }

  return {
    grant(callId, access) {
      const nowMs = now()
      if (closed(callId, nowMs)) return
      const existing = calls.get(callId)
      if (existing?.ended) return
      const next = { requestId: access.requestId, oid: access.oid, tid: access.tid }
      for (const [id, state] of calls) {
        if (id !== callId && sameAccess(state.access, next)) state.access = null
      }
      const state = ensure(callId, nowMs)
      state.access = next
      state.touchedAt = nowMs
    },
    apply(callId, notification, nowMs) {
      if (closed(callId, now())) return
      const record = asRecord(notification)
      if (record && Array.isArray(record.value)) {
        for (const item of record.value) this.apply(callId, item, nowMs)
        return
      }
      const state = ensure(callId, now())
      if (state.ended) return
      state.touchedAt = now()
      const dropped = record ? ingest(state, callId, record, nowMs) : 1
      writeLog(state, dropped)
    },
    end(callId) {
      const state = calls.get(callId)
      if (!state) return
      state.people.clear()
      state.ended = true
      state.touchedAt = now()
    },
    read(access) {
      const nowMs = now()
      for (const [id, state] of calls) {
        if (!sameAccess(state.access, access)) continue
        if (state.ended || nowMs - state.touchedAt > IDLE_MS) {
          seal(id, nowMs)
          return {
            status: 200,
            body: { requestId: access.requestId, names: [], count: 0, ended: true }
          }
        }
        const names = activeNames(state)
        return {
          status: 200,
          body: { requestId: access.requestId, names, count: names.length, ended: false }
        }
      }
      return { status: 403, body: { state: 'refused' } }
    },
    records(callId) {
      const state = calls.get(callId)
      if (!state || state.ended) return []
      return [...state.people.values()]
        .map((person) => ({
          displayName: person.displayName,
          joinedAtMs: person.joinedAtMs,
          leftAtMs: person.leftAtMs,
          role: person.role
        }))
        .sort((a, b) => a.joinedAtMs - b.joinedAtMs || a.displayName.localeCompare(b.displayName))
    }
  }
}

function sameAccess(held: RosterAccess | null, access: RosterAccess): boolean {
  return !!held && held.requestId === access.requestId && held.oid === access.oid && held.tid === access.tid
}

function activeNames(state: CallState): string[] {
  return [...state.people.values()]
    .filter((person) => person.leftAtMs === null && !person.inLobby)
    .sort((a, b) => a.joinedAtMs - b.joinedAtMs || a.displayName.localeCompare(b.displayName))
    .map((person) => person.displayName)
}

function ingest(state: CallState, callId: string, notification: Record<string, unknown>, nowMs: number): number {
  const listed = listedPeople(notification)
  const urlCall = callIdFrom(notification.resourceUrl)
  if (urlCall && urlCall !== callId) return Math.max(listed.people.length, 1)
  const changeType = typeof notification.changeType === 'string' ? notification.changeType : 'updated'
  if (listed.people.length === 0) {
    if (!listed.snapshot) return 1
    markMissingLeft(state, new Set(), nowMs)
    return 0
  }
  const seen = new Set<string>()
  let dropped = 0
  for (const item of listed.people) {
    const id = takePerson(state, item, changeType, nowMs)
    if (!id) dropped += 1
    else seen.add(id)
  }
  if (listed.snapshot) markMissingLeft(state, seen, nowMs)
  return dropped
}

function markMissingLeft(state: CallState, seen: ReadonlySet<string>, nowMs: number): void {
  for (const person of state.people.values()) {
    if (seen.has(person.id) || person.leftAtMs !== null) continue
    person.leftAtMs = nowMs
  }
}

function listedPeople(notification: Record<string, unknown>): { people: unknown[]; snapshot: boolean } {
  const delta = notification['participants@delta']
  if (Array.isArray(delta)) return { people: delta, snapshot: false }
  const data = notification.resourceData
  if (Array.isArray(data)) return listedArray(data)
  if (data && typeof data === 'object') return { people: [data], snapshot: false }
  return { people: [], snapshot: false }
}

/** A bare participant array is the whole roster. A deltaParticipants wrapper is a change list. */
function listedArray(data: unknown[]): { people: unknown[]; snapshot: boolean } {
  const inner: unknown[] = []
  let wrapped = false
  for (const item of data) {
    const record = asRecord(item)
    if (!record || !Array.isArray(record.participants)) continue
    wrapped = true
    inner.push(...record.participants)
  }
  if (wrapped) return { people: inner, snapshot: false }
  return { people: data, snapshot: true }
}

function takePerson(state: CallState, item: unknown, changeType: string, nowMs: number): string | null {
  const raw = asRecord(item)
  if (!raw) return null
  const id = cleanId(raw.id)
  if (!id) return null
  const party = partyOf(raw)
  if (!party) return null
  if (party.bot) return id
  const leaving = changeType === 'deleted' || removed(raw)
  const sequence = sequenceOf(raw.rosterSequenceNumber)
  const existing = state.people.get(id)
  if (!existing) {
    if (leaving) return id
    const person: Person = {
      id,
      displayName: party.name,
      joinedAtMs: nowMs,
      leftAtMs: null,
      role: roleOf(raw.role),
      inLobby: raw.isInLobby === true,
      sequence
    }
    state.people.set(id, person)
    return id
  }
  if (sequence !== null && existing.sequence !== null && sequence < existing.sequence) return id
  if (sequence !== null) existing.sequence = sequence
  if (leaving) {
    if (existing.leftAtMs === null) existing.leftAtMs = nowMs
    return id
  }
  existing.displayName = party.name
  if (typeof raw.isInLobby === 'boolean') existing.inLobby = raw.isInLobby
  const role = roleOf(raw.role)
  if (role) existing.role = role
  if (existing.leftAtMs !== null) existing.leftAtMs = null
  return id
}

function partyOf(raw: Record<string, unknown>): { name: string; bot: boolean } | null {
  const info = asRecord(raw.info)
  const identity = info ? asRecord(info.identity) : null
  if (!identity) return null
  const user = identityName(identity.user)
  if (user) return { name: user, bot: false }
  const guest = identityName(identity.guest)
  if (guest) return { name: guest, bot: false }
  const phone = identityName(identity.phone)
  if (phone) return { name: phone, bot: false }
  const device = identityName(identity.device)
  if (device) return { name: device, bot: false }
  const application = identityName(identity.application)
  if (application) return { name: application, bot: true }
  const instance = identityName(identity.applicationInstance)
  if (instance) return { name: instance, bot: true }
  return null
}

function identityName(value: unknown): string | null {
  const record = asRecord(value)
  if (!record || typeof record.displayName !== 'string') return null
  return cleanRosterDisplayName(record.displayName)
}

function cleanId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (id.length < 1 || id.length > 80) return null
  if (/[\u0000-\u001f\u007f]/.test(id)) return null
  return id
}

function roleOf(value: unknown): string | null {
  return typeof value === 'string' && ROLE.test(value) ? value : null
}

function sequenceOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function removed(raw: Record<string, unknown>): boolean {
  return !!raw.removedState && typeof raw.removedState === 'object'
}

function callIdFrom(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = /\/communications\/calls\/([^/]+)/.exec(value)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}
