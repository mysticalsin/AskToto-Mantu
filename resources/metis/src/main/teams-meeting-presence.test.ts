import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTeamsMeetingPresence, type TeamsPresenceDeps } from './teams-meeting-presence'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => 'tok') }))
vi.mock('./logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./store', () => ({ getSettings: vi.fn(() => ({})) }))

const THREAD_A = '19:meeting_alpha001@thread.v2'
const THREAD_B = '19:meeting_beta002@thread.v2'
const JOIN_URL_A = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_alpha001%40thread.v2/0'
const JOIN_URL_B = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_beta002%40thread.v2/0'
const PRESENCE_URL = 'https://presence.mantu.example'
const SCOPE = 'api://metis-presence/.default'

const ENABLED_SETTINGS = {
  teamsChatNotice: true,
  teamsPresenceJoin: true,
  teamsPresenceUrl: PRESENCE_URL,
  teamsPresenceScope: SCOPE
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('teams-meeting-presence (join & crash-safe leave)', () => {
  let dir: string
  let idSeq: number

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metis-teams-presence-'))
    idSeq = 0
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function makeDeps(overrides: Partial<TeamsPresenceDeps> = {}): TeamsPresenceDeps {
    return {
      getToken: vi.fn(async () => 'bearer-presence'),
      fetch: vi.fn(async (url: string | URL | Request) => {
        const s = String(url)
        if (s.endsWith('/v1/presence/join')) return jsonResp({ state: 'announced' })
        if (s.endsWith('/v1/presence/leave')) return jsonResp({ state: 'left' })
        return jsonResp({}, 404)
      }) as unknown as typeof fetch,
      userDataDir: () => dir,
      now: () => 1_700_000_000_000,
      randomId: () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`,
      log: vi.fn(),
      boundMs: 500,
      exitBoundMs: 120,
      ...overrides
    }
  }

  it('does nothing when teamsChatNotice is off', async () => {
    const deps = makeDeps()
    const ctrl = createTeamsMeetingPresence(deps)
    const out = await ctrl.onStart({ ...ENABLED_SETTINGS, teamsChatNotice: false }, async () => ({
      threadId: THREAD_A,
      joinWebUrl: JOIN_URL_A
    }))
    expect(out).toEqual({ status: 'off' })
    expect(deps.getToken).not.toHaveBeenCalled()
    expect(deps.fetch).not.toHaveBeenCalled()
  })

  it('falls back to chat card when presence is off, URL is empty/http, or scope is empty', async () => {
    const deps = makeDeps()
    const ctrl = createTeamsMeetingPresence(deps)
    const meeting = async () => ({ threadId: THREAD_A, joinWebUrl: JOIN_URL_A })

    expect(await ctrl.onStart({ ...ENABLED_SETTINGS, teamsPresenceJoin: false }, meeting)).toEqual({
      status: 'fallback',
      reason: 'disabled'
    })
    expect(await ctrl.onStart({ ...ENABLED_SETTINGS, teamsPresenceUrl: '' }, meeting)).toEqual({
      status: 'fallback',
      reason: 'unconfigured'
    })
    expect(await ctrl.onStart({ ...ENABLED_SETTINGS, teamsPresenceUrl: 'http://insecure.example' }, meeting)).toEqual({
      status: 'fallback',
      reason: 'unconfigured'
    })
    expect(await ctrl.onStart({ ...ENABLED_SETTINGS, teamsPresenceScope: '' }, meeting)).toEqual({
      status: 'fallback',
      reason: 'unconfigured'
    })
    expect(deps.fetch).not.toHaveBeenCalled()
  })

  it('joins via /v1/presence/join, persists active session, deduplicates repeat Listen, and leaves cleanly on stop', async () => {
    const deps = makeDeps()
    const ctrl = createTeamsMeetingPresence(deps)
    const meeting = async () => ({ threadId: THREAD_A, joinWebUrl: JOIN_URL_A })

    const first = await ctrl.onStart(ENABLED_SETTINGS, meeting)
    expect(first).toEqual({ status: 'joined', state: 'announced' })
    expect(ctrl.hasActiveSession()).toBe(true)
    expect(existsSync(join(dir, 'teams-presence-active.json'))).toBe(true)

    const second = await ctrl.onStart(ENABLED_SETTINGS, meeting)
    expect(second).toEqual({ status: 'already-joined' })
    expect(deps.fetch).toHaveBeenCalledTimes(1)

    const left = await ctrl.onStop()
    expect(left).toBe(true)
    expect(ctrl.hasActiveSession()).toBe(false)
    expect(existsSync(join(dir, 'teams-presence-active.json'))).toBe(false)
    expect(deps.fetch).toHaveBeenCalledTimes(2)
    expect(String(vi.mocked(deps.fetch).mock.calls[1][0])).toBe(`${PRESENCE_URL}/v1/presence/leave`)

    // Rejoin after leave succeeds cleanly.
    const third = await ctrl.onStart(ENABLED_SETTINGS, meeting)
    expect(third).toEqual({ status: 'joined', state: 'announced' })
  })

  it('falls back on 503/403/refused/no-token without persisting an active session', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResp({}, 503))
      .mockResolvedValueOnce(jsonResp({ state: 'refused', reason: 'not_member' }, 200))
    const deps = makeDeps({ fetch: fetchMock as unknown as typeof fetch })
    const ctrl = createTeamsMeetingPresence(deps)
    const meeting = async () => ({ threadId: THREAD_A, joinWebUrl: JOIN_URL_A })

    expect(await ctrl.onStart(ENABLED_SETTINGS, meeting)).toEqual({ status: 'fallback', reason: 'http_503' })
    expect(await ctrl.onStart(ENABLED_SETTINGS, meeting)).toEqual({ status: 'fallback', reason: 'refused' })
    expect(ctrl.hasActiveSession()).toBe(false)
    expect(existsSync(join(dir, 'teams-presence-active.json'))).toBe(false)
  })

  it('leaves immediately if stop arrives while join response is still in flight', async () => {
    let resolveJoin!: (r: Response) => void
    const joinGate = new Promise<Response>((res) => {
      resolveJoin = res
    })
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/v1/presence/join')) return joinGate
      return jsonResp({ state: 'left' })
    })
    const deps = makeDeps({ fetch: fetchMock as unknown as typeof fetch })
    const ctrl = createTeamsMeetingPresence(deps)

    const startPromise = ctrl.onStart(ENABLED_SETTINGS, async () => ({
      threadId: THREAD_A,
      joinWebUrl: JOIN_URL_A
    }))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    void ctrl.onStop()
    resolveJoin(jsonResp({ state: 'joining' }))

    expect(await startPromise).toEqual({ status: 'cancelled' })
    expect(ctrl.hasActiveSession()).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${PRESENCE_URL}/v1/presence/leave`)
  })

  it('crash recovery: leaves persisted disk session BEFORE any new join, and skips new join if leave returns 500', async () => {
    const seeded = {
      threadId: THREAD_A,
      requestId: '11111111-1111-4111-8111-111111111111',
      baseUrl: PRESENCE_URL,
      scope: SCOPE,
      joinedAt: 1_699_999_000_000
    }
    const file = join(dir, 'teams-presence-active.json')
    writeFileSync(file, JSON.stringify(seeded), 'utf8')

    // Case 1: leave returns 500 -> file kept, new join skipped.
    const failFetch = vi.fn(async () => jsonResp({}, 500))
    const ctrl1 = createTeamsMeetingPresence(makeDeps({ fetch: failFetch as unknown as typeof fetch }))
    const blocked = await ctrl1.onStart(ENABLED_SETTINGS, async () => ({
      threadId: THREAD_B,
      joinWebUrl: JOIN_URL_B
    }))
    expect(blocked).toEqual({ status: 'pending-leave-blocked' })
    expect(failFetch).toHaveBeenCalledTimes(1)
    expect(String(failFetch.mock.calls[0][0])).toBe(`${PRESENCE_URL}/v1/presence/leave`)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(seeded)

    // Case 2: leave succeeds -> leaves THREAD_A first, then joins THREAD_B.
    const okDeps = makeDeps()
    const ctrl2 = createTeamsMeetingPresence(okDeps)
    const joined = await ctrl2.onStart(ENABLED_SETTINGS, async () => ({
      threadId: THREAD_B,
      joinWebUrl: JOIN_URL_B
    }))
    expect(joined).toEqual({ status: 'joined', state: 'announced' })
    expect(vi.mocked(okDeps.fetch).mock.calls.map((c) => String(c[0]))).toEqual([
      `${PRESENCE_URL}/v1/presence/leave`,
      `${PRESENCE_URL}/v1/presence/join`
    ])
  })

  it('when a teammate already has Métis in the call (state: already), joins quietly without spawning a 2nd bot or kicking theirs on stop', async () => {
    const fetchMock = vi.fn(async () => jsonResp({ state: 'already' }))
    const deps = makeDeps({ fetch: fetchMock as unknown as typeof fetch })
    const ctrl = createTeamsMeetingPresence(deps)
    const out = await ctrl.onStart(ENABLED_SETTINGS, async () => ({
      threadId: THREAD_A,
      joinWebUrl: JOIN_URL_A
    }))
    expect(out).toEqual({ status: 'joined', state: 'already' })
    expect(ctrl.hasActiveSession()).toBe(false)
    expect(existsSync(join(dir, 'teams-presence-active.json'))).toBe(false)
    expect(await ctrl.onStop()).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('overlapping stop-then-start waits for the in-flight leave, sends a fresh join, and never deletes the new crash file', async () => {
    let resolveLeave!: (r: Response) => void
    const leaveGate = new Promise<Response>((res) => {
      resolveLeave = res
    })
    const calls: string[] = []
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url)
      calls.push(s)
      if (s.endsWith('/v1/presence/leave')) return leaveGate
      return jsonResp({ state: 'announced' })
    })
    const deps = makeDeps({ fetch: fetchMock as unknown as typeof fetch })
    const ctrl = createTeamsMeetingPresence(deps)
    const meetingA = async () => ({ threadId: THREAD_A, joinWebUrl: JOIN_URL_A })

    expect(await ctrl.onStart(ENABLED_SETTINGS, meetingA)).toEqual({ status: 'joined', state: 'announced' })
    const stopPromise = ctrl.onStop()
    await vi.waitFor(() => expect(calls).toEqual([`${PRESENCE_URL}/v1/presence/join`, `${PRESENCE_URL}/v1/presence/leave`]))

    // Restart Listen while /v1/presence/leave is still in flight.
    const restartPromise = ctrl.onStart(ENABLED_SETTINGS, meetingA)
    resolveLeave(jsonResp({ state: 'left' }))

    expect(await stopPromise).toBe(true)
    expect(await restartPromise).toEqual({ status: 'joined', state: 'announced' })
    expect(calls).toEqual([
      `${PRESENCE_URL}/v1/presence/join`,
      `${PRESENCE_URL}/v1/presence/leave`,
      `${PRESENCE_URL}/v1/presence/join`
    ])
    expect(ctrl.hasActiveSession()).toBe(true)
    const disk = JSON.parse(readFileSync(join(dir, 'teams-presence-active.json'), 'utf8')) as { requestId: string }
    expect(disk.requestId).toBe('00000000-0000-4000-8000-000000000003')
  })

  it('returns pending-leave-blocked (never already-joined) when an in-flight leave fails or times out during restart', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/v1/presence/leave')) return jsonResp({}, 500)
      return jsonResp({ state: 'announced' })
    })
    const deps = makeDeps({ fetch: fetchMock as unknown as typeof fetch, boundMs: 80 })
    const ctrl = createTeamsMeetingPresence(deps)
    const meetingA = async () => ({ threadId: THREAD_A, joinWebUrl: JOIN_URL_A })

    expect(await ctrl.onStart(ENABLED_SETTINGS, meetingA)).toEqual({ status: 'joined', state: 'announced' })
    const stopPromise = ctrl.onStop()
    const restart = await ctrl.onStart(ENABLED_SETTINGS, meetingA)
    expect(await stopPromise).toBe(false)
    expect(restart).toEqual({ status: 'pending-leave-blocked' })
  })

  it('stop during an in-flight join followed by immediate restart waits for drain and sends a fresh join (never already-joined)', async () => {
    let resolveFirstJoin!: (r: Response) => void
    let joinCalls = 0
    const calls: string[] = []
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url)
      calls.push(s)
      if (s.endsWith('/v1/presence/join')) {
        joinCalls += 1
        if (joinCalls === 1) {
          return new Promise<Response>((res) => {
            resolveFirstJoin = res
          })
        }
        return jsonResp({ state: 'announced' })
      }
      return jsonResp({ state: 'left' })
    })
    const deps = makeDeps({ fetch: fetchMock as unknown as typeof fetch })
    const ctrl = createTeamsMeetingPresence(deps)
    const meetingA = async () => ({ threadId: THREAD_A, joinWebUrl: JOIN_URL_A })

    const firstStart = ctrl.onStart(ENABLED_SETTINGS, meetingA)
    await vi.waitFor(() => expect(calls).toEqual([`${PRESENCE_URL}/v1/presence/join`]))
    void ctrl.onStop()
    const secondStart = ctrl.onStart(ENABLED_SETTINGS, meetingA)
    resolveFirstJoin(jsonResp({ state: 'joining' }))

    expect(await firstStart).toEqual({ status: 'cancelled' })
    expect(await secondStart).toEqual({ status: 'joined', state: 'announced' })
    expect(calls).toEqual([
      `${PRESENCE_URL}/v1/presence/join`,
      `${PRESENCE_URL}/v1/presence/leave`,
      `${PRESENCE_URL}/v1/presence/join`
    ])
    expect(ctrl.hasActiveSession()).toBe(true)
    expect(existsSync(join(dir, 'teams-presence-active.json'))).toBe(true)
  })

  it('finishExit is strictly bounded when token never settles', async () => {
    const seeded = {
      threadId: THREAD_A,
      requestId: '11111111-1111-4111-8111-111111111111',
      baseUrl: PRESENCE_URL,
      scope: SCOPE,
      joinedAt: 1_699_999_000_000
    }
    writeFileSync(join(dir, 'teams-presence-active.json'), JSON.stringify(seeded), 'utf8')
    const hangingToken = () => new Promise<string | null>(() => {})
    const ctrl = createTeamsMeetingPresence(makeDeps({ getToken: hangingToken, exitBoundMs: 50 }))
    const t0 = Date.now()
    const result = await ctrl.finishExit(50)
    expect(result).toBe(false)
    expect(Date.now() - t0).toBeLessThan(300)
  })
})
