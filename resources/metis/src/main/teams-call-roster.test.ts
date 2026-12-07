import { beforeEach, describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { canonicalRosterName, labelDiarizedTurn } from '../shared/speaker-attribution/roster-names'
import { createRosterTable, type RosterLog, type RosterTable } from '../../teams-presence/src/call-roster'
import {
  attributeWindowSpeaker,
  clearTeamsRosterBindings,
  createTeamsRosterFeed,
  labelVoiceCluster,
  resetTeamsRosterSession,
  teamsRosterCandidates,
  type TeamsRosterFetch
} from './features/speaker-attribution/roster-session'

const NIA = 'Nia Quill'
const ORIN = 'Orin Pell'
const SERA = 'Sera Voss'
const BOT = 'Metis Note'
const REQ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const REQ_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
const OID_A = 'person-nia'
const OID_B = 'person-orin'
const TID = 'tenant-north'
const CALL_A = 'call-north'
const CALL_B = 'call-south'
const BASE = 'https://presence.invalid'
const LIVE = 'roster-live'

function windowRead(
  clusterLabel: string,
  windowName: string,
  activeAtMs: number,
  speechStartMs = activeAtMs - 50,
  speechEndMs = activeAtMs + 50
): string {
  const read = { sessionId: LIVE, clusterLabel, windowName, activeAtMs, speechStartMs, speechEndMs }
  return (attributeWindowSpeaker as (input: typeof read) => string)(read)
}

function user(id: string, displayName: string, extra: Record<string, unknown> = {}): unknown {
  return {
    changeType: 'created',
    resourceUrl: `/communications/calls/${CALL_A}/participants/${id}`,
    resourceData: {
      id,
      info: { identity: { user: { displayName } } },
      isMuted: false,
      isInLobby: false,
      ...extra
    }
  }
}

function updated(id: string, displayName: string, extra: Record<string, unknown> = {}): unknown {
  return {
    changeType: 'updated',
    resourceUrl: `/communications/calls/${CALL_A}/participants/${id}`,
    resourceData: {
      id,
      info: { identity: { user: { displayName } } },
      rosterSequenceNumber: 2,
      ...extra
    }
  }
}

describe('Teams call roster feeds speaker names', () => {
  const logs: RosterLog[] = []
  let table: RosterTable

  beforeEach(() => {
    logs.length = 0
    resetTeamsRosterSession()
    table = createRosterTable((entry) => logs.push(entry))
  })

  it('builds the roster from join, rename and leave, and excludes the bot', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA, { role: 'presenter' }), 1_000)
    table.apply(
      CALL_A,
      {
        changeType: 'created',
        resourceData: {
          id: 'p-bot',
          info: { identity: { application: { displayName: BOT } } },
          isMuted: true
        }
      },
      1_100
    )
    table.apply(CALL_A, user('p-orin', ORIN), 1_200)
    table.apply(CALL_A, updated('p-nia', 'Nia Quill Moss', { role: 'presenter', rosterSequenceNumber: 3 }), 2_000)

    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 200,
      body: { requestId: REQ_A, names: ['Nia Quill Moss', ORIN], count: 2, ended: false }
    })
    expect(table.records(CALL_A)).toEqual([
      { displayName: 'Nia Quill Moss', joinedAtMs: 1_000, leftAtMs: null, role: 'presenter' },
      { displayName: ORIN, joinedAtMs: 1_200, leftAtMs: null, role: null }
    ])

    table.apply(
      CALL_A,
      updated('p-orin', ORIN, { removedState: { reason: 'left' }, rosterSequenceNumber: 4 }),
      3_000
    )
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({
      names: ['Nia Quill Moss'],
      count: 1
    })
    expect(table.records(CALL_A).find((row) => row.displayName === ORIN)?.leftAtMs).toBe(3_000)

    table.apply(
      CALL_A,
      {
        changeType: 'deleted',
        resourceData: {
          id: 'p-nia',
          info: { identity: { user: { displayName: 'Nia Quill Moss' } } }
        }
      },
      4_000
    )
    expect(table.records(CALL_A).find((row) => row.displayName === 'Nia Quill Moss')?.leftAtMs).toBe(4_000)
    expect(JSON.stringify(table.records(CALL_A))).not.toContain(BOT)
  })

  it('keeps the first join time, ignores a stale sequence, and drops a lobby guest until they enter', () => {
    table.apply(CALL_A, user('p-sera', SERA, { isInLobby: true }), 500)
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).status).toBe(403)
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({ names: [], count: 0 })
    table.apply(CALL_A, updated('p-sera', SERA, { isInLobby: false, rosterSequenceNumber: 2 }), 800)
    expect(table.records(CALL_A)).toEqual([
      { displayName: SERA, joinedAtMs: 500, leftAtMs: null, role: null }
    ])
    table.apply(CALL_A, updated('p-sera', 'Sera Voss Old', { rosterSequenceNumber: 1 }), 900)
    expect(table.records(CALL_A)[0]?.displayName).toBe(SERA)
    table.apply(CALL_A, updated('p-sera', SERA, { removedState: { reason: 'left' }, rosterSequenceNumber: 3 }), 1_000)
    table.apply(CALL_A, updated('p-sera', SERA, { removedState: { reason: 'left' }, rosterSequenceNumber: 4 }), 1_500)
    expect(table.records(CALL_A)[0]?.leftAtMs).toBe(1_000)
  })

  it('accepts a delta batch and a participants array without mixing two calls', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.grant(CALL_B, { requestId: REQ_B, oid: OID_B, tid: TID })
    table.apply(
      CALL_A,
      {
        eventType: 'rosterUpdated',
        'participants@delta': [
          { id: 'p-nia', info: { identity: { user: { displayName: NIA } } }, isInLobby: false },
          {
            id: 'p-orin',
            info: { identity: { user: { displayName: ORIN } } },
            removedState: { reason: 'left' }
          }
        ]
      },
      100
    )
    table.apply(
      CALL_B,
      {
        changeType: 'updated',
        resourceUrl: `/communications/calls/${CALL_B}/participants`,
        resourceData: [
          { id: 'p-sera', info: { identity: { user: { displayName: SERA } } }, isInLobby: false },
          { id: 'p-bot', info: { identity: { application: { displayName: BOT } } } }
        ]
      },
      100
    )
    table.apply(
      CALL_A,
      {
        changeType: 'created',
        resourceUrl: `/communications/calls/${CALL_B}/participants/p-leak`,
        resourceData: { id: 'p-leak', info: { identity: { user: { displayName: 'Leak Name' } } } }
      },
      300
    )
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({ names: [NIA] })
    expect(table.read({ requestId: REQ_B, oid: OID_B, tid: TID }).body).toMatchObject({ names: [SERA] })
    expect(JSON.stringify(table.records(CALL_A))).not.toContain('Leak Name')
    expect(JSON.stringify(table.records(CALL_B))).not.toContain(NIA)
  })

  it('gives names only to the desktop that presents the same request id and user token', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.grant(CALL_B, { requestId: REQ_B, oid: OID_B, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA), 1)
    table.apply(
      CALL_B,
      {
        changeType: 'created',
        resourceUrl: `/communications/calls/${CALL_B}/participants/p-orin`,
        resourceData: { id: 'p-orin', info: { identity: { user: { displayName: ORIN } } }, isInLobby: false }
      },
      1
    )
    expect(table.read({ requestId: REQ_B, oid: OID_A, tid: TID })).toEqual({
      status: 403,
      body: { state: 'refused' }
    })
    expect(table.read({ requestId: REQ_A, oid: OID_B, tid: TID })).toEqual({
      status: 403,
      body: { state: 'refused' }
    })
    expect(JSON.stringify(table.read({ requestId: REQ_B, oid: OID_A, tid: TID }))).not.toContain(NIA)
    expect(JSON.stringify(table.read({ requestId: REQ_A, oid: OID_B, tid: TID }))).not.toContain(ORIN)
    const own = table.read({ requestId: REQ_A, oid: OID_A, tid: TID })
    expect(own.status).toBe(200)
    if (own.status === 200) expect(own.body.names).toEqual([NIA])
  })

  it('keeps a request id on the latest call when the same desktop joins again', () => {
    const access = { requestId: REQ_A, oid: OID_A, tid: TID }
    table.grant(CALL_A, access)
    table.apply(CALL_A, user('p-nia', NIA), 1)
    table.grant(CALL_B, access)
    table.apply(
      CALL_B,
      {
        changeType: 'created',
        resourceUrl: `/communications/calls/${CALL_B}/participants/p-orin`,
        resourceData: { id: 'p-orin', info: { identity: { user: { displayName: ORIN } } }, isInLobby: false }
      },
      2
    )
    const body = table.read(access)
    expect(body.status).toBe(200)
    if (body.status === 200) expect(body.body.names).toEqual([ORIN])
    expect(JSON.stringify(body)).not.toContain(NIA)
    table.end(CALL_B)
    expect(table.read(access)).toEqual({
      status: 200,
      body: { requestId: REQ_A, names: [], count: 0, ended: true }
    })
  })

  it('drops the in-memory roster when the call ends', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA, { role: 'attendee' }), 10)
    table.end(CALL_A)
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    expect(table.records(CALL_A)).toEqual([])
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 200,
      body: { requestId: REQ_A, names: [], count: 0, ended: true }
    })
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 403,
      body: { state: 'refused' }
    })
    table.apply(CALL_A, user('p-nia', NIA), 11)
    expect(table.records(CALL_A)).toEqual([])
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).status).toBe(403)
    expect(JSON.stringify(logs)).not.toContain(NIA)
  })

  it('ignores malformed people and never writes a name, token or payload into the log', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, null, 1)
    table.apply(CALL_A, { changeType: 'created', resourceData: { id: 'p-mail' } }, 2)
    table.apply(
      CALL_A,
      user('p-mail', 'nia.quill@example.test'),
      3
    )
    table.apply(CALL_A, user('p-blank', '   '), 4)
    table.apply(CALL_A, user('p-nia', `  ${NIA}  `), 5)
    table.apply(
      CALL_A,
      {
        value: [{ changeType: 'created', resourceData: { info: { identity: { user: { displayName: NIA } } } } }]
      },
      6
    )
    expect(table.records(CALL_A).some((row) => row.displayName === 'Pax Holm')).toBe(false)
    table.apply(
      CALL_A,
      {
        changeType: 'created',
        resourceData: {
          id: 'p-phone',
          info: { identity: { phone: { displayName: 'Pax Holm' } } },
          isInLobby: false
        }
      },
      7
    )
    expect(table.records(CALL_A).map((row) => row.displayName)).toEqual([NIA, 'Pax Holm'])
    const dumped = JSON.stringify(logs)
    for (const secret of [NIA, BOT, 'nia.quill@example.test', 'token-nia-secret', REQ_A]) {
      expect(dumped).not.toContain(secret)
    }
    expect(logs.every((entry) => Object.keys(entry).sort().join() === 'dropped,evt,joined,left,present')).toBe(true)
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.every((entry) => entry.evt === 'teams.presence.roster')).toBe(true)
  })

  it('keeps a guest and a room, and excludes an application instance', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(
      CALL_A,
      {
        changeType: 'created',
        resourceData: {
          id: 'p-guest',
          info: { identity: { guest: { displayName: 'Lark Ives' } } },
          isInLobby: false
        }
      },
      10
    )
    table.apply(
      CALL_A,
      {
        changeType: 'created',
        resourceData: {
          id: 'p-room',
          info: { identity: { device: { displayName: 'North Room' } } },
          isInLobby: false
        }
      },
      20
    )
    table.apply(
      CALL_A,
      {
        changeType: 'created',
        resourceData: {
          id: 'p-instance',
          info: { identity: { applicationInstance: { displayName: 'Note Bot' } } },
          isInLobby: false
        }
      },
      30
    )
    expect(table.records(CALL_A).map((row) => row.displayName)).toEqual(['Lark Ives', 'North Room'])
    expect(JSON.stringify(table.records(CALL_A))).not.toContain('Note Bot')
    expect(JSON.stringify(logs)).not.toContain('Lark Ives')
    expect(JSON.stringify(logs)).not.toContain('North Room')
    expect(JSON.stringify(logs)).not.toContain('Note Bot')
  })

  it('treats a full participant list as the live roster and marks a missing person left', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA), 100)
    table.apply(CALL_A, user('p-orin', ORIN), 200)
    table.apply(
      CALL_A,
      {
        changeType: 'updated',
        resourceUrl: `/communications/calls/${CALL_A}/participants`,
        resourceData: [
          { id: 'p-nia', info: { identity: { user: { displayName: NIA } } }, isInLobby: false },
          { id: 'p-bot', info: { identity: { application: { displayName: BOT } } }, isInLobby: false }
        ]
      },
      300
    )
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({
      names: [NIA],
      count: 1,
      ended: false
    })
    expect(table.records(CALL_A).find((row) => row.displayName === NIA)?.joinedAtMs).toBe(100)
    expect(table.records(CALL_A).find((row) => row.displayName === ORIN)?.leftAtMs).toBe(300)
    expect(JSON.stringify(table.records(CALL_A))).not.toContain(BOT)
    table.apply(CALL_A, updated('p-orin', ORIN, { rosterSequenceNumber: 5 }), 400)
    expect(table.records(CALL_A).find((row) => row.displayName === ORIN)?.leftAtMs).toBeNull()
    expect(table.records(CALL_A).find((row) => row.displayName === ORIN)?.joinedAtMs).toBe(200)
  })

  it('reads a delta participant wrapper without treating it as the full roster', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA), 10)
    table.apply(
      CALL_A,
      {
        changeType: 'updated',
        resourceUrl: `/communications/calls/${CALL_A}/participants`,
        resourceData: [
          {
            participants: [
              {
                id: 'p-guest',
                info: { identity: { guest: { displayName: 'Lark Ives' } } },
                isInLobby: false,
                rosterSequenceNumber: 4
              },
              {
                id: 'p-orin',
                info: { identity: { user: { displayName: ORIN } } },
                removedState: { reason: 'Removed from roster' },
                rosterSequenceNumber: 4
              }
            ]
          }
        ]
      },
      40
    )
    expect(table.records(CALL_A).map((row) => row.displayName)).toEqual([NIA, 'Lark Ives'])
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({
      names: [NIA, 'Lark Ives']
    })
  })

  it('treats an empty participant list as nobody left in the call', () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA), 100)
    table.apply(CALL_A, { changeType: 'updated', resourceUrl: `/communications/calls/${CALL_A}` }, 150)
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({ names: [NIA] })
    table.apply(
      CALL_A,
      {
        changeType: 'updated',
        resourceUrl: `/communications/calls/${CALL_A}/participants`,
        resourceData: [{ participants: [] }]
      },
      180
    )
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({ names: [NIA] })
    table.apply(
      CALL_A,
      {
        changeType: 'updated',
        resourceUrl: `/communications/calls/${CALL_A}/participants`,
        resourceData: []
      },
      200
    )
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).body).toMatchObject({
      names: [],
      count: 0,
      ended: false
    })
    expect(table.records(CALL_A).find((row) => row.displayName === NIA)?.leftAtMs).toBe(200)
    expect(JSON.stringify(logs)).not.toContain(NIA)
  })

  it('the desktop applies a poll only for its own request id and clears names when the call ends', async () => {
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.grant(CALL_B, { requestId: REQ_B, oid: OID_B, tid: TID })
    table.apply(CALL_A, user('p-nia', NIA), 1)
    table.apply(
      CALL_B,
      {
        changeType: 'created',
        resourceUrl: `/communications/calls/${CALL_B}/participants/p-orin`,
        resourceData: { id: 'p-orin', info: { identity: { user: { displayName: ORIN } } }, isInLobby: false }
      },
      1
    )
    const tokens = new Map([
      ['token-nia-secret', { oid: OID_A, tid: TID }],
      ['token-orin-secret', { oid: OID_B, tid: TID }]
    ])
    const seen: string[] = []
    const audits: { count: number }[] = []
    const desktopLogs: { evt: string; count: number }[] = []
    const fetchImpl: TeamsRosterFetch = async (url, init) => {
      seen.push(url)
      const requestId = new URL(url).searchParams.get('requestId') ?? ''
      const token = init.headers.Authorization?.slice('Bearer '.length) ?? ''
      const auth = tokens.get(token)
      if (!auth || init.method !== 'GET' || !url.startsWith(`${BASE}/v1/presence/roster?`)) {
        return { status: 403, body: { state: 'refused' } }
      }
      return table.read({ requestId, oid: auth.oid, tid: auth.tid })
    }
    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl,
      audit: (event, detail) => {
        expect(event).toBe('teams.presence.roster')
        audits.push(detail)
      },
      log: (entry) => desktopLogs.push(entry)
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('applied')
    expect(teamsRosterCandidates()).toEqual([NIA])
    expect(feed.candidates()).toEqual([NIA])
    expect(audits).toEqual([{ count: 1 }])

    const mismatched = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({
        status: 200,
        body: { requestId: REQ_B, names: [ORIN], count: 1, ended: false, dominantSpeaker: ORIN }
      }),
      audit: () => {
        throw new Error('mismatched poll must not be audited')
      },
      log: () => {
        throw new Error('mismatched poll must not be logged')
      }
    })
    mismatched.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await mismatched.pullOnce()).toBe('ignored')
    expect(teamsRosterCandidates()).toEqual([NIA])

    table.end(CALL_A)
    expect(await feed.pullOnce()).toBe('ended')
    expect(teamsRosterCandidates()).toEqual([])
    expect(feed.candidates()).toEqual([])
    expect(JSON.stringify({ audits, desktopLogs, seen })).not.toContain(NIA)
    expect(JSON.stringify({ audits, desktopLogs, seen })).not.toContain(ORIN)
    expect(JSON.stringify({ audits, desktopLogs })).not.toContain('token-nia-secret')
    expect(seen.some((url) => url.includes(REQ_B))).toBe(false)
  })

  it('refuses a non-https service, keeps names when the poll fails, and drops a late response after stop', async () => {
    const audits: unknown[] = []
    let resolveGate: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      resolveGate = () => resolve()
    })
    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async (_url, init) => {
        await gate
        if (init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        return {
          status: 200,
          body: { requestId: REQ_A, names: [NIA], count: 99, ended: false }
        }
      },
      audit: (_event, detail) => audits.push(detail),
      log: () => undefined
    })
    feed.start({ requestId: REQ_A, baseUrl: 'http://presence.invalid', token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('refused')
    expect(feed.candidates()).toEqual([])

    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    const pending = feed.pullOnce()
    feed.stop()
    resolveGate()
    expect(await pending).toBe('stale')
    expect(teamsRosterCandidates()).toEqual([])
    expect(audits).toEqual([])

    const flaky = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => {
        throw new Error('network down')
      },
      audit: () => undefined,
      log: () => undefined
    })
    flaky.start({ requestId: REQ_A, baseUrl: `${BASE}/`, token: 'token-nia-secret' })
    const seeded = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({
        status: 200,
        body: { requestId: REQ_A, names: [ORIN], count: 5, ended: false }
      }),
      audit: () => undefined,
      log: () => undefined
    })
    seeded.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await seeded.pullOnce()).toBe('applied')
    expect(audits).toEqual([])
    expect(seeded.candidates()).toEqual([ORIN])
    expect(teamsRosterCandidates()).toEqual([ORIN])
    const failed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => {
        throw new Error(`down ${NIA}`)
      },
      audit: () => undefined,
      log: (entry) => {
        expect(JSON.stringify(entry)).not.toContain(NIA)
      }
    })
    failed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await failed.pullOnce()).toBe('refused')
    expect(teamsRosterCandidates()).toEqual([ORIN])
  })

  it(
    'prefers the roster display name for a near-match window speaker and leaves other turns as Speaker n',
    async () => {
    expect(canonicalRosterName('Nia Q', [NIA, ORIN])).toBe(NIA)
    expect(canonicalRosterName('nia quill', [NIA, ORIN])).toBe(NIA)
    expect(canonicalRosterName('Nia Q.', [NIA])).toBe(NIA)
    expect(canonicalRosterName('Orin', [NIA, ORIN])).toBe(ORIN)
    expect(canonicalRosterName('Nia', [NIA, 'Nia Moss'])).toBeNull()
    expect(canonicalRosterName('Metis Note', [NIA, ORIN])).toBeNull()
    expect(canonicalRosterName('Mute', [NIA])).toBeNull()
    expect(labelDiarizedTurn('Speaker 2', 'Nia Q', [NIA, ORIN])).toBe(NIA)
    expect(labelDiarizedTurn('Speaker 3', null, [NIA, ORIN])).toBe('Speaker 3')
    expect(labelDiarizedTurn('Speaker 3', 'Someone Else', [NIA])).toBe('Speaker 3')
    expect(labelDiarizedTurn('not-a-label', null, [NIA])).toBe('Speaker 1')

    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({
        status: 200,
        body: { requestId: REQ_A, names: [NIA, ORIN], count: 2, ended: false }
      }),
      audit: () => undefined,
      log: () => undefined
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('applied')
    expect(windowRead('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(windowRead('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    clearTeamsRosterBindings()
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(teamsRosterCandidates()).toEqual([NIA, ORIN])
    expect(windowRead('Speaker 2', 'Nia Q', 3_000)).toBe('Speaker 2')
    expect(windowRead('Speaker 2', 'Nia Q', 4_000)).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 4')).toBe('Speaker 4')
    feed.stop()
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(teamsRosterCandidates()).toEqual([])
  })

  it('drops a bound display name when that person leaves the roster', async () => {
    let names = [NIA, ORIN]
    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({
        status: 200,
        body: { requestId: REQ_A, names, count: names.length, ended: false }
      }),
      audit: () => undefined,
      log: () => undefined
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('applied')
    expect(windowRead('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(windowRead('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    expect(windowRead('Speaker 3', 'Orin', 3_000)).toBe('Speaker 3')
    expect(windowRead('Speaker 3', 'Orin', 4_000)).toBe(ORIN)
    names = [ORIN]
    expect(await feed.pullOnce()).toBe('applied')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe(ORIN)
    expect(teamsRosterCandidates()).toEqual([ORIN])
    feed.stop()
  })

  it('schedules a short poll and cancels it on stop', () => {
    let scheduled = 0
    let stopped = false
    const feed = createTeamsRosterFeed({
      fetchImpl: async () => ({ status: 403, body: { state: 'refused' } }),
      audit: () => undefined,
      log: () => undefined,
      schedule: (_tick, everyMs) => {
        expect(everyMs).toBeGreaterThan(0)
        expect(everyMs).toBeLessThanOrEqual(3_000)
        scheduled += 1
        return () => {
          stopped = true
        }
      }
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(scheduled).toBe(1)
    feed.stop()
    expect(stopped).toBe(true)
  })

  it('drops a late roster after the desktop switches request id', async () => {
    let resolveGate: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      resolveGate = () => resolve()
    })
    const feed = createTeamsRosterFeed({
      fetchImpl: async () => {
        await gate
        return { status: 200, body: { requestId: REQ_A, names: [ORIN], count: 1, ended: false } }
      },
      audit: () => undefined,
      log: () => undefined,
      schedule: () => () => undefined
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    const pending = feed.pullOnce()
    feed.start({ requestId: REQ_B, baseUrl: BASE, token: 'token-orin-secret' })
    resolveGate()
    expect(await pending).toBe('stale')
    expect(feed.candidates()).toEqual([])
    expect(teamsRosterCandidates()).toEqual([])
    expect(JSON.stringify(feed.candidates())).not.toContain(ORIN)
  })

  it('times out a hung poll without keeping a name from the error', async () => {
    const feed = createTeamsRosterFeed({
      poll: false,
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        }),
      audit: () => undefined,
      log: (entry) => {
        expect(JSON.stringify(entry)).not.toContain(NIA)
      }
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('refused')
    expect(feed.candidates()).toEqual([])
  })

  it('declares the count-only audit event and wires cluster labels through the roster session', () => {
    const logger = readModuleSource(__dirname, './logger').text
    const speaker = readModuleSource(__dirname, './speaker-id').text
    const session = readModuleSource(__dirname, './features/speaker-attribution/roster-session').text
    const service = readModuleSource(__dirname, '../../teams-presence/src/call-roster').text
    expect(logger).toContain("'teams.presence.roster'")
    expect(logger).toContain("auditLog('teams.presence.roster'")
    const names = readModuleSource(__dirname, '../shared/speaker-attribution/roster-names').text
    expect(speaker).toContain('labelVoiceCluster(')
    expect(speaker).toContain('clearTeamsRosterBindings')
    expect(speaker).toContain('remapRosterBindings')
    expect(speaker).toContain('LIVE_ROSTER_SESSION')
    expect(speaker).toContain('displayName')
    expect(speaker).not.toContain('labelVoiceCluster(assigned.label)')
    expect(session).toContain("audit('teams.presence.roster'")
    expect(session).toContain('cleanRosterDisplayName')
    expect(session).not.toMatch(/VITEST/)
    expect(session).not.toMatch(/console\.log/)
    expect(names).toContain('export function cleanRosterDisplayName')
    expect(service).toContain('cleanRosterDisplayName')
    expect(service).not.toContain('function cleanDisplayName')
    expect(service).not.toMatch(/console\.log|writeFile|localStorage|storage\.put/)
    expect(session).not.toMatch(/\bdarwin\b|\bwin32\b/)
    expect(service).not.toContain('dominantSpeaker')
  })
})
