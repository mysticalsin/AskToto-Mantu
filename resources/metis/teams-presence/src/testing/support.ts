import { vi } from 'vitest'
import worker from '../index'
import { MeetingPresence, MEETING_RECORD_KEY } from '../presence-do'
import { clearJwksCache } from '../entra-jwt'
import { clearTokenCache } from '../graph'
import { meetingKey } from '../audit'
import type { Env } from '../env'

/** Visibly synthetic UUID: 00000000-0000-4000-8000-0000000000 plus two digits. Not a real id. */
export function syntheticGuid(nn: number): string {
  if (!Number.isInteger(nn) || nn < 0 || nn > 99) throw new Error('synthetic guid out of range')
  return `00000000-0000-4000-8000-0000000000${String(nn).padStart(2, '0')}`
}

export const APP_ID = syntheticGuid(1)
export const TENANT = syntheticGuid(2)
export const OTHER_TENANT = syntheticGuid(3)
export const CATALOG = syntheticGuid(4)
export const OID = syntheticGuid(5)
export const ORGANIZER = syntheticGuid(6)
export const REQUEST_ID = syntheticGuid(7)
export const DEVICE_A = syntheticGuid(8)
export const DEVICE_B = syntheticGuid(9)
export const OTHER_OID = syntheticGuid(10)
const FIXTURE_MATERIAL = 'synthetic-test-secret-01'
export const SECRET = FIXTURE_MATERIAL
export const ACCESS_TOKEN = 'synthetic-access-token-01'
export const THREAD = '19:meeting_fictitious@thread.v2'
export const JOIN_URL = 'https://teams.microsoft.com/l/meetup-join/fictitious'
export const PERSON = 'Ada Example'
export const ORIGIN = 'https://presence.example.test'
export const NOW_MS = 1_700_000_000_000
export const NOW_SEC = Math.floor(NOW_MS / 1000)
export const FIXTURE_KID = 'synthetic-kid-01'
export const CALL_ID = 'call-1'
export const INSTALL_ID = 'install-1'
export { MEETING_RECORD_KEY }

export interface RecordedCall {
  url: string
  method: string
  body: string
  authorization: string
}

export interface MemoryStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  deleteAll(): Promise<void>
  setAlarm(time: number): Promise<void>
  getAlarm(): Promise<number | null>
  deleteAlarm(): Promise<void>
}

export interface TestEnv extends Env {
  storageFor(id: string): MemoryStorage
  alarm(id: string): Promise<void>
}

type FetchRule = (call: RecordedCall) => Response | null | Promise<Response | null>

const calls: RecordedCall[] = []
let rules: FetchRule[] = []
let keyPair: CryptoKeyPair | null = null
let publicJwk: JsonWebKey | null = null
let memberThread = THREAD

export function recorded(): readonly RecordedCall[] {
  return calls
}

/** Audit events are one structured object on the Worker logger (`console.info`). */
export function captureAuditLines(): string[] {
  const logs: string[] = []
  vi.spyOn(console, 'info').mockImplementation(entry => {
    logs.push(JSON.stringify(entry))
  })
  return logs
}

export function setFetchRules(next: FetchRule[]): void {
  rules = next
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? undefined : { 'content-type': 'application/json' }
  })
}

export function fixturePublicJwk(): JsonWebKey {
  if (!publicJwk) throw new Error('fixture key was not generated')
  return { ...publicJwk }
}

export async function useFixtureKeys(): Promise<void> {
  keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  )
  const exported = await crypto.subtle.exportKey('jwk', keyPair.publicKey)
  publicJwk = { ...exported, kid: FIXTURE_KID, alg: 'RS256', use: 'sig' }
}

function encodePart(value: unknown): string {
  const json = typeof value === 'string' ? value : JSON.stringify(value)
  return btoa(json).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

export async function signJwt(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = {}
): Promise<string> {
  if (!keyPair) throw new Error('fixture key was not generated')
  const h = { alg: 'RS256', typ: 'JWT', kid: FIXTURE_KID, ...header }
  const data = `${encodePart(h)}.${encodePart(payload)}`
  if (h.alg === 'none') return `${data}.`
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    keyPair.privateKey,
    new TextEncoder().encode(data)
  )
  let binary = ''
  for (const byte of new Uint8Array(sig)) binary += String.fromCharCode(byte)
  const sigPart = btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${data}.${sigPart}`
}

export function presenceClaims(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: `api://${APP_ID}`,
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
    tid: TENANT,
    oid: OID,
    scp: 'Presence.Join',
    nbf: NOW_SEC - 10,
    exp: NOW_SEC + 3600,
    ...over
  }
}

export function graphCallbackClaims(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: APP_ID,
    iss: 'https://api.botframework.com',
    tid: TENANT,
    nbf: NOW_SEC - 10,
    exp: NOW_SEC + 3600,
    ...over
  }
}

export function botClaims(serviceUrl: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: APP_ID,
    iss: 'https://api.botframework.com',
    serviceUrl,
    nbf: NOW_SEC - 10,
    exp: NOW_SEC + 3600,
    ...over
  }
}

function isJwks(url: string): boolean {
  return (
    url.includes('/discovery/v2.0/keys') ||
    url.includes('login.botframework.com') ||
    url.includes('api.aps.skype.com')
  )
}

function jwksResponse(url: string): Response {
  if (!publicJwk) throw new Error('fixture key was not generated')
  const key = { ...publicJwk }
  if (url.includes('login.botframework.com')) key.endorsements = ['msteams']
  return jsonResponse(200, { keys: [key] })
}

function meetingFixture(threadId: string): unknown {
  return {
    chatInfo: { threadId, messageId: '0' },
    participants: {
      organizer: {
        identity: { user: { id: ORGANIZER, displayName: PERSON, tenantId: TENANT } }
      }
    }
  }
}

function membershipThread(url: string): string | null {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    const index = parts.indexOf('chats')
    if (index < 0 || parts[index + 2]) return null
    const id = parts[index + 1]
    return id ? decodeURIComponent(id) : null
  } catch {
    return null
  }
}

function defaultMicrosoft(call: RecordedCall): Response {
  const { url, method } = call
  if (url.startsWith('https://login.microsoftonline.com/') && url.includes('/oauth2/v2.0/token')) {
    return jsonResponse(200, { token_type: 'Bearer', expires_in: 3600, access_token: ACCESS_TOKEN })
  }
  if (method === 'GET' && url.includes('/onlineMeetings')) {
    return jsonResponse(200, { value: [meetingFixture(memberThread)] })
  }
  if (method === 'GET' && url.includes('/installedApps')) {
    return jsonResponse(200, { value: [{ id: 'install-from-list' }] })
  }
  if (method === 'GET' && url.includes('/chats/')) {
    const thread = membershipThread(url)
    if (thread) memberThread = thread
    return jsonResponse(200, { id: 'chat' })
  }
  if (method === 'POST' && url.includes('/installedApps')) return jsonResponse(201, { id: INSTALL_ID })
  if (method === 'POST' && url.includes('/v3/conversations/') && url.includes('/activities')) {
    return jsonResponse(201, { id: 'activity-1' })
  }
  let pathname = ''
  try {
    pathname = new URL(url).pathname
  } catch {
    return jsonResponse(500, { error: 'bad-fixture-url' })
  }
  if (method === 'POST' && /\/communications\/calls\/[^/]+\/mute$/.test(pathname)) return jsonResponse(200, {})
  if (method === 'POST' && pathname === '/v1.0/communications/calls') return jsonResponse(201, { id: CALL_ID })
  if (method === 'DELETE' && pathname.includes('/communications/calls/')) return jsonResponse(204, null)
  if (method === 'DELETE' && pathname.includes('/installedApps/')) return jsonResponse(204, null)
  return jsonResponse(500, { error: 'unhandled-fixture' })
}

async function readCall(input: RequestInfo | URL, init?: RequestInit): Promise<RecordedCall> {
  const request = input instanceof Request ? input : null
  const url = request ? request.url : input instanceof URL ? input.href : String(input)
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
  const headers = new Headers(init?.headers ?? request?.headers)
  let body = ''
  if (typeof init?.body === 'string') body = init.body
  else if (init?.body instanceof Uint8Array) body = new TextDecoder().decode(init.body)
  else if (init?.body) body = await new Response(init.body).text()
  else if (request) body = await request.clone().text()
  return { url, method, body, authorization: headers.get('authorization') ?? '' }
}

export function installFetch(): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = await readCall(input, init)
    calls.push(call)
    if (isJwks(call.url)) return jwksResponse(call.url)
    for (const rule of rules) {
      const hit = await rule(call)
      if (hit) return hit
    }
    return defaultMicrosoft(call)
  })
}

export async function resetHarness(): Promise<void> {
  await useFixtureKeys()
  clearJwksCache()
  clearTokenCache()
  calls.length = 0
  rules = []
  memberThread = THREAD
  vi.restoreAllMocks()
  vi.spyOn(Date, 'now').mockReturnValue(NOW_MS)
  installFetch()
}

class MemoryStorageImpl implements MemoryStorage {
  private readonly map = new Map<string, unknown>()
  private alarmAt: number | null = null

  async get<T>(key: string): Promise<T | undefined> {
    const value = this.map.get(key)
    return value === undefined ? undefined : (structuredClone(value) as T)
  }

  async put(key: string, value: unknown): Promise<void> {
    this.map.set(key, structuredClone(value))
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key)
  }

  async deleteAll(): Promise<void> {
    this.map.clear()
    this.alarmAt = null
  }

  async setAlarm(time: number): Promise<void> {
    this.alarmAt = time
  }

  async getAlarm(): Promise<number | null> {
    return this.alarmAt
  }

  async deleteAlarm(): Promise<void> {
    this.alarmAt = null
  }
}

export function createTestEnv(overrides: Partial<Env> = {}): TestEnv {
  const env = {
    PRESENCE_ENABLED: 'on',
    PRESENCE_APP_ID: APP_ID,
    ALLOWED_TENANTS: TENANT,
    TEAMS_APP_CATALOG_ID: CATALOG,
    PRESENCE_CLIENT_SECRET: SECRET,
    PRESENCE_UNINSTALL: 'on',
    ...overrides
  } as TestEnv
  const objects = new Map<string, MeetingPresence>()
  const storages = new Map<string, MemoryStorage>()
  const ns = {
    idFromName(name: string): string {
      return name
    },
    get(id: unknown): { fetch(request: Request): Promise<Response>; alarm(): Promise<void> } {
      const key = String(id)
      let object = objects.get(key)
      if (!object) {
        const storage = new MemoryStorageImpl()
        storages.set(key, storage)
        object = new MeetingPresence({ storage }, env)
        objects.set(key, object)
      }
      const current = object
      return {
        fetch: (request: Request) => current.fetch(request),
        alarm: () => current.alarm()
      }
    }
  }
  env.MEETING_PRESENCE = ns
  env.storageFor = (id: string) => {
    ns.get(id)
    const storage = storages.get(id)
    if (!storage) throw new Error(`missing storage for ${id}`)
    return storage
  }
  env.alarm = (id: string) => ns.get(id).alarm()
  return env
}

export function joinBody(threadId = THREAD, requestId = REQUEST_ID): Record<string, string> {
  return { threadId, joinWebUrl: JOIN_URL, requestId }
}

export async function postJoin(env: TestEnv, body: unknown, token?: string): Promise<Response> {
  return worker.fetch(
    new Request(`${ORIGIN}/v1/presence/join`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    }),
    env
  )
}

export async function postLeave(env: TestEnv, body: unknown, token: string): Promise<Response> {
  return worker.fetch(
    new Request(`${ORIGIN}/v1/presence/leave`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    }),
    env
  )
}

export async function postCallback(
  env: TestEnv,
  token: string | null,
  body: unknown,
  key: string,
  stream?: ReadableStream
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const init: RequestInit = { method: 'POST', headers }
  if (stream) {
    init.body = stream
    ;(init as RequestInit & { duplex: 'half' }).duplex = 'half'
  } else {
    init.body = JSON.stringify(body)
  }
  return worker.fetch(new Request(`${ORIGIN}/v1/presence/callback?k=${key}`, init), env)
}

export async function postMessages(env: TestEnv, token: string | null, body: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  return worker.fetch(
    new Request(`${ORIGIN}/api/messages`, { method: 'POST', headers, body: JSON.stringify(body) }),
    env
  )
}

export async function signedPresenceToken(over: Record<string, unknown> = {}): Promise<string> {
  return signJwt(presenceClaims(over))
}

export async function happyJoin(env: TestEnv = createTestEnv()): Promise<{
  env: TestEnv
  token: string
  full: string
  response: Response
}> {
  const token = await signedPresenceToken()
  const response = await postJoin(env, joinBody(), token)
  const { full } = await meetingKey(THREAD)
  return { env, token, full, response }
}

export function graphCalls(list: readonly RecordedCall[] = calls): RecordedCall[] {
  return list.filter(call => call.url.startsWith('https://graph.microsoft.com/'))
}

export function callCreates(list: readonly RecordedCall[] = calls): RecordedCall[] {
  return list.filter(call => {
    if (call.method !== 'POST') return false
    try {
      return new URL(call.url).pathname === '/v1.0/communications/calls'
    } catch {
      return false
    }
  })
}

export function muteCalls(list: readonly RecordedCall[] = calls): RecordedCall[] {
  return list.filter(call => call.method === 'POST' && /\/communications\/calls\/[^/]+\/mute$/.test(pathOf(call.url)))
}

export function callDeletes(list: readonly RecordedCall[] = calls): RecordedCall[] {
  return list.filter(
    call => call.method === 'DELETE' && pathOf(call.url).includes('/communications/calls/')
  )
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

export async function meetingRecord(env: TestEnv, threadId = THREAD): Promise<Record<string, unknown> | undefined> {
  const { full } = await meetingKey(threadId)
  return env.storageFor(full).get(MEETING_RECORD_KEY)
}
