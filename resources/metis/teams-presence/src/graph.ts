import { allowedFetch } from './allowlist'
import { isGuid } from './contract'

/**
 * ASSUMED: https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow
 * Token host and scope below. Not re-read this session.
 */
const GRAPH_SCOPE = 'https://graph.microsoft.com/.default'

/**
 * ASSUMED: https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow
 * Delegated scopes named by the brief: Chat.ReadBasic and OnlineMeetings.Read.
 */
const USER_SCOPE = 'https://graph.microsoft.com/Chat.ReadBasic https://graph.microsoft.com/OnlineMeetings.Read'

/**
 * VERIFIED: https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
 * Single-tenant token URL uses the app tenant. Scope is https://api.botframework.com/.default.
 */
const BOT_SCOPE = 'https://api.botframework.com/.default'

const GRAPH = 'https://graph.microsoft.com/v1.0'

export interface GraphApp {
  appId: string
  secret: string
  tenantId: string
}

export interface MeetingLookup {
  threadId: string
  messageId: string
  organizerId: string
  organizerTid: string | null
}

interface CachedToken {
  token: string
  expiresAt: number
}

const tokens = new Map<string, CachedToken>()

export function clearTokenCache(): void {
  tokens.clear()
}

export function graphAppToken(app: GraphApp): Promise<string | null> {
  return acquire(app, GRAPH_SCOPE)
}

export function userToken(app: GraphApp, assertion: string): Promise<string | null> {
  return acquire(app, USER_SCOPE, assertion)
}

export function botToken(app: GraphApp): Promise<string | null> {
  return acquire(app, BOT_SCOPE)
}

export async function proveMembership(
  token: string,
  threadId: string
): Promise<'member' | 'not_member' | 'unavailable'> {
  const id = pathId(threadId)
  if (!id) return 'unavailable'
  const response = await allowedFetch(`${GRAPH}/chats/${id}`, { headers: bearer(token) })
  const status = response.status
  await response.body?.cancel()
  if (status === 200) return 'member'
  if (status === 403 || status === 404) return 'not_member'
  return 'unavailable'
}

export async function installMeetingApp(
  token: string,
  threadId: string,
  catalogId: string
): Promise<{ ok: true; installId: string | null } | { ok: false }> {
  const id = pathId(threadId)
  if (!id || !isGuid(catalogId)) return { ok: false }
  const response = await allowedFetch(`${GRAPH}/chats/${id}/installedApps`, {
    method: 'POST',
    headers: jsonHeaders(token),
    body: JSON.stringify({
      'teamsApp@odata.bind': `${GRAPH}/appCatalogs/teamsApps/${catalogId}`,
      consentedPermissionSet: {
        resourceSpecificPermissions: [
          { permissionValue: 'Calls.JoinGroupCalls.Chat', permissionType: 'Application' }
        ]
      }
    })
  })
  if (response.status === 409) {
    await response.body?.cancel()
    return { ok: true, installId: await findInstall(token, id, catalogId) }
  }
  if (response.status !== 200 && response.status !== 201) {
    await response.body?.cancel()
    return { ok: false }
  }
  const body = await readJson(response)
  const installId = body && typeof body === 'object' && typeof (body as { id?: unknown }).id === 'string'
    ? (body as { id: string }).id
    : null
  return { ok: true, installId }
}

export async function lookupOnlineMeeting(token: string, joinWebUrl: string): Promise<MeetingLookup | null> {
  const filter = `JoinWebUrl eq '${joinWebUrl.replace(/'/g, "''")}'`
  const url = `${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`
  const response = await allowedFetch(url, { headers: bearer(token) })
  if (!response.ok) {
    await response.body?.cancel()
    return null
  }
  const body = await readJson(response)
  const value = body && typeof body === 'object' ? (body as { value?: unknown }).value : null
  const first = Array.isArray(value) ? value[0] : null
  if (!first || typeof first !== 'object') return null
  const chat = (first as { chatInfo?: unknown }).chatInfo
  const user = organizerUser(first)
  if (!chat || typeof chat !== 'object' || typeof (chat as { threadId?: unknown }).threadId !== 'string') return null
  if (!user || typeof user.id !== 'string') return null
  const messageId = typeof (chat as { messageId?: unknown }).messageId === 'string'
    ? (chat as { messageId: string }).messageId
    : '0'
  const organizerTid = typeof user.tenantId === 'string' ? user.tenantId : null
  return { threadId: (chat as { threadId: string }).threadId, messageId, organizerId: user.id, organizerTid }
}

export async function createServiceCall(input: {
  token: string
  callbackUri: string
  threadId: string
  messageId: string
  organizerId: string
  tenantId: string
}): Promise<string | null> {
  const response = await allowedFetch(`${GRAPH}/communications/calls`, {
    method: 'POST',
    headers: jsonHeaders(input.token),
    body: JSON.stringify({
      '@odata.type': '#microsoft.graph.call',
      callbackUri: input.callbackUri,
      requestedModalities: ['audio'],
      mediaConfig: { '@odata.type': '#microsoft.graph.serviceHostedMediaConfig' },
      chatInfo: {
        '@odata.type': '#microsoft.graph.chatInfo',
        threadId: input.threadId,
        messageId: input.messageId
      },
      meetingInfo: {
        '@odata.type': '#microsoft.graph.organizerMeetingInfo',
        organizer: {
          '@odata.type': '#microsoft.graph.identitySet',
          user: {
            '@odata.type': '#microsoft.graph.identity',
            id: input.organizerId,
            tenantId: input.tenantId
          }
        }
      },
      tenantId: input.tenantId
    })
  })
  if (!response.ok) {
    await response.body?.cancel()
    return null
  }
  const body = await readJson(response)
  const id = body && typeof body === 'object' ? (body as { id?: unknown }).id : null
  return typeof id === 'string' && pathId(id) ? id : null
}

export async function muteServiceCall(token: string, callId: string): Promise<boolean> {
  const id = pathId(callId)
  if (!id) return false
  const response = await allowedFetch(`${GRAPH}/communications/calls/${id}/mute`, {
    method: 'POST',
    headers: jsonHeaders(token),
    body: JSON.stringify({ clientContext: 'presence' })
  })
  await response.body?.cancel()
  return response.ok
}

export async function deleteServiceCall(token: string, callId: string): Promise<boolean> {
  const id = pathId(callId)
  if (!id) return false
  const response = await allowedFetch(`${GRAPH}/communications/calls/${id}`, {
    method: 'DELETE',
    headers: bearer(token)
  })
  await response.body?.cancel()
  return response.ok || response.status === 404
}

export async function uninstallMeetingApp(token: string, threadId: string, installId: string): Promise<boolean> {
  const chat = pathId(threadId)
  const install = pathId(installId)
  if (!chat || !install) return false
  const response = await allowedFetch(`${GRAPH}/chats/${chat}/installedApps/${install}`, {
    method: 'DELETE',
    headers: bearer(token)
  })
  await response.body?.cancel()
  return response.ok || response.status === 404
}

async function findInstall(token: string, chatId: string, catalogId: string): Promise<string | null> {
  const filter = encodeURIComponent(`teamsApp/id eq '${catalogId}'`)
  const url = `${GRAPH}/chats/${chatId}/installedApps?$expand=teamsApp&$filter=${filter}`
  const response = await allowedFetch(url, { headers: bearer(token) })
  if (!response.ok) {
    await response.body?.cancel()
    return null
  }
  const body = await readJson(response)
  const value = body && typeof body === 'object' ? (body as { value?: unknown }).value : null
  const first = Array.isArray(value) ? value[0] : null
  if (!first || typeof first !== 'object' || typeof (first as { id?: unknown }).id !== 'string') return null
  return (first as { id: string }).id
}

function organizerUser(meeting: object): { id?: unknown; tenantId?: unknown } | null {
  const participants = (meeting as { participants?: unknown }).participants
  if (!participants || typeof participants !== 'object') return null
  const organizer = (participants as { organizer?: unknown }).organizer
  if (!organizer || typeof organizer !== 'object') return null
  const identity = (organizer as { identity?: unknown }).identity
  if (!identity || typeof identity !== 'object') return null
  const user = (identity as { user?: unknown }).user
  if (!user || typeof user !== 'object') return null
  return user as { id?: unknown; tenantId?: unknown }
}

async function acquire(app: GraphApp, scope: string, assertion?: string): Promise<string | null> {
  if (!isGuid(app.tenantId) || !isGuid(app.appId) || app.secret.length === 0) return null
  const assertionKey = assertion ? await digest(assertion) : 'app'
  const cacheKey = `${app.tenantId}|${app.appId}|${scope}|${assertionKey}`
  const now = Date.now()
  const hit = tokens.get(cacheKey)
  if (hit && hit.expiresAt - 60_000 > now) return hit.token
  const form = new URLSearchParams()
  form.set('client_id', app.appId)
  form.set('client_secret', app.secret)
  form.set('scope', scope)
  if (assertion) {
    form.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer')
    form.set('requested_token_use', 'on_behalf_of')
    form.set('assertion', assertion)
  } else {
    form.set('grant_type', 'client_credentials')
  }
  const url = `https://login.microsoftonline.com/${app.tenantId}/oauth2/v2.0/token`
  const response = await allowedFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  })
  if (!response.ok) {
    await response.body?.cancel()
    return null
  }
  const body = await readJson(response)
  const access = body && typeof body === 'object' ? (body as { access_token?: unknown }).access_token : null
  const expiresIn = body && typeof body === 'object' ? (body as { expires_in?: unknown }).expires_in : null
  if (typeof access !== 'string' || access.length === 0) return null
  const seconds = typeof expiresIn === 'number' && expiresIn > 120 ? expiresIn : 3600
  tokens.set(cacheKey, { token: access, expiresAt: now + seconds * 1000 })
  return access
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

function jsonHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
}

export function isGraphResourceId(value: string): boolean {
  return /^[\w:@.-]{1,200}$/.test(value)
}

function pathId(value: string): string | null {
  if (!isGraphResourceId(value)) return null
  return encodeURIComponent(value)
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  let hex = ''
  for (const byte of new Uint8Array(hash)) hex += byte.toString(16).padStart(2, '0')
  return hex
}
