import { callBinding, isAllowedOutbound } from './allowlist'
import { meetingKey } from './audit'
import { sameServiceUrl } from './bot'
import {
  healthResponseSchema,
  joinBodySchema,
  joinResponseSchema,
  leaveBodySchema,
  leaveResponseSchema,
  parseGuidList,
  threadIdSchema
} from './contract'
import type { Env } from './env'
import { botProfile, graphCallbackProfile, presenceProfile, verifyRs256Jwt } from './entra-jwt'
import { bearerToken, emptyResponse, jsonResponse, readJson, releaseUnread } from './http'
import { MeetingPresence } from './presence-do'

export { MeetingPresence }
export type { Env }

const JOIN = '/v1/presence/join'
const LEAVE = '/v1/presence/leave'
const CALLBACK = '/v1/presence/callback'
const MESSAGES = '/api/messages'
const HEALTH = '/v1/presence/health'
const ROUTES = new Set([JOIN, LEAVE, CALLBACK, MESSAGES, HEALTH])

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (!ROUTES.has(url.pathname)) return jsonResponse(404, { error: 'not_found' })
    if (url.pathname === HEALTH) {
      if (request.method !== 'GET') return jsonResponse(405, { error: 'method_not_allowed' })
      const body = { ok: true as const, enabled: env.PRESENCE_ENABLED === 'on' }
      return jsonResponse(200, healthResponseSchema.parse(body))
    }
    if (request.method !== 'POST') return jsonResponse(405, { error: 'method_not_allowed' })
    if (url.pathname === JOIN && env.PRESENCE_ENABLED !== 'on') {
      releaseUnread(request)
      return jsonResponse(503, { state: 'disabled' })
    }
    if (url.pathname === CALLBACK) return handleCallback(request, env, url)
    if (url.pathname === MESSAGES) return handleMessages(request, env)
    if (url.pathname === LEAVE) return handleLeave(request, env)
    return handleJoin(request, env, url)
  }
}

export default worker

async function handleJoin(request: Request, env: Env, url: URL): Promise<Response> {
  const parsed = await readJson(request)
  if (!parsed.ok) return jsonResponse(parsed.status, { error: parsed.error })
  const body = joinBodySchema.safeParse(parsed.value)
  if (!body.success) return jsonResponse(400, { error: 'bad_request' })
  const token = bearerToken(request)
  if (!token) return jsonResponse(401, { error: 'unauthorized' })
  const verified = await verifyRs256Jwt(
    token,
    presenceProfile(env.PRESENCE_APP_ID ?? '', parseGuidList(env.ALLOWED_TENANTS))
  )
  if (!verified.ok) return authFailure(verified.reason)
  if (request.signal.aborted) return jsonResponse(503, { state: 'unavailable' })
  const key = await meetingKey(body.data.threadId)
  const identity = {
    threadId: body.data.threadId,
    oid: verified.oid,
    deviceId: verified.deviceId ?? ''
  }
  const stopWatch = watchJoinAbort(request.signal, () => dispatch(env, key.full, '/leave', identity))
  try {
    const response = await dispatch(env, key.full, '/join', {
      ...identity,
      joinWebUrl: body.data.joinWebUrl,
      tid: verified.tid,
      userToken: token,
      origin: url.origin
    })
    return gate(response, joinResponseSchema)
  } finally {
    stopWatch()
  }
}

function watchJoinAbort(signal: AbortSignal, cancel: () => Promise<Response>): () => void {
  const onAbort = (): void => {
    void cancel()
  }
  if (signal.aborted) {
    onAbort()
    return () => undefined
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

async function handleLeave(request: Request, env: Env): Promise<Response> {
  const parsed = await readJson(request)
  if (!parsed.ok) return jsonResponse(parsed.status, { error: parsed.error })
  const body = leaveBodySchema.safeParse(parsed.value)
  if (!body.success) return jsonResponse(400, { error: 'bad_request' })
  const token = bearerToken(request)
  if (!token) return jsonResponse(401, { error: 'unauthorized' })
  const verified = await verifyRs256Jwt(
    token,
    presenceProfile(env.PRESENCE_APP_ID ?? '', parseGuidList(env.ALLOWED_TENANTS))
  )
  if (!verified.ok) return authFailure(verified.reason)
  const key = await meetingKey(body.data.threadId)
  const response = await dispatch(env, key.full, '/leave', {
    threadId: body.data.threadId,
    oid: verified.oid,
    deviceId: verified.deviceId ?? ''
  })
  return gate(response, leaveResponseSchema)
}

async function handleCallback(request: Request, env: Env, url: URL): Promise<Response> {
  const token = bearerToken(request)
  if (!token) {
    releaseUnread(request)
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const verified = await verifyRs256Jwt(
    token,
    graphCallbackProfile(env.PRESENCE_APP_ID ?? '', parseGuidList(env.ALLOWED_TENANTS))
  )
  if (!verified.ok) {
    releaseUnread(request)
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const key = url.searchParams.get('k') ?? ''
  if (!/^[0-9a-f]{64}$/.test(key)) return jsonResponse(400, { error: 'bad_request' })
  const parsed = await readJson(request)
  if (!parsed.ok) return jsonResponse(parsed.status, { error: parsed.error })
  const response = await dispatch(env, key, '/callback', parsed.value)
  return relay(response)
}

async function handleMessages(request: Request, env: Env): Promise<Response> {
  const token = bearerToken(request)
  if (!token) {
    releaseUnread(request)
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const verified = await verifyRs256Jwt(token, botProfile(env.PRESENCE_APP_ID ?? ''))
  if (!verified.ok || !verified.serviceUrl) {
    releaseUnread(request)
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await readJson(request)
  if (!parsed.ok) {
    if (parsed.status === 413 || parsed.status === 415) return jsonResponse(parsed.status, { error: parsed.error })
    return emptyResponse(200)
  }
  const activity = peekActivity(parsed.value)
  if (!activity || activity.type !== 'conversationUpdate') return emptyResponse(200)
  if (!activity.serviceUrl || !activity.conversationId) return emptyResponse(200)
  if (!sameServiceUrl(verified.serviceUrl, activity.serviceUrl)) return jsonResponse(401, { error: 'unauthorized' })
  if (!isAllowedOutbound(activity.serviceUrl)) return emptyResponse(200)
  if (!threadIdSchema.safeParse(activity.conversationId).success) return emptyResponse(200)
  const key = await meetingKey(activity.conversationId)
  await dispatch(env, key.full, '/service-url', {
    serviceUrl: activity.serviceUrl,
    threadId: activity.conversationId
  })
  return emptyResponse(200)
}

function authFailure(reason: 'unauthorized' | 'tenant' | 'scope'): Response {
  if (reason === 'tenant') return jsonResponse(403, { state: 'refused', reason: 'tenant' })
  if (reason === 'scope') return jsonResponse(403, { state: 'refused', reason: 'scope' })
  return jsonResponse(401, { error: 'unauthorized' })
}

async function dispatch(env: Env, id: string, path: string, body: unknown): Promise<Response> {
  const namespace = env.MEETING_PRESENCE
  if (!namespace) return jsonResponse(503, { state: 'unavailable' })
  return callBinding(
    namespace.get(namespace.idFromName(id)),
    new Request(`https://presence.internal${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  )
}

async function gate(
  response: Response,
  schema: { safeParse(value: unknown): { success: boolean } }
): Promise<Response> {
  const relayed = await relay(response)
  if (relayed.status === 503) return relayed
  const text = await relayed.clone().json().catch(() => null)
  if (!schema.safeParse(text).success) return jsonResponse(503, { state: 'unavailable' })
  return relayed
}

async function relay(response: Response): Promise<Response> {
  const text = await response.text()
  if (!text) return emptyResponse(response.status)
  try {
    return jsonResponse(response.status, JSON.parse(text) as unknown)
  } catch {
    return emptyResponse(response.status)
  }
}

function peekActivity(value: unknown): { type: string; serviceUrl?: string; conversationId?: string } | null {
  if (!value || typeof value !== 'object') return null
  const type = (value as { type?: unknown }).type
  if (typeof type !== 'string') return null
  const serviceUrl = (value as { serviceUrl?: unknown }).serviceUrl
  const conversation = (value as { conversation?: unknown }).conversation
  const conversationId =
    conversation && typeof conversation === 'object' ? (conversation as { id?: unknown }).id : undefined
  return {
    type,
    serviceUrl: typeof serviceUrl === 'string' ? serviceUrl : undefined,
    conversationId: typeof conversationId === 'string' ? conversationId : undefined
  }
}
