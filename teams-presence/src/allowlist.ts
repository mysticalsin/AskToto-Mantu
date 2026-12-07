import { REQUEST_TIMEOUT_MS } from './contract'
import type { PresenceStub } from './env'

const FIXED_HOSTS = new Set([
  'login.microsoftonline.com',
  'graph.microsoft.com',
  'login.botframework.com',
  'api.aps.skype.com',
  'smba.trafficmanager.net'
])

export function isAllowedOutbound(raw: string, trustedServiceUrls: readonly string[] = []): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  const userinfo = url.username !== '' || url.password !== ''
  if (url.protocol !== 'https:' || userinfo || url.port !== '') return false
  if (FIXED_HOSTS.has(url.hostname)) return true
  return trustedServiceUrls.some(item => {
    try {
      const trusted = new URL(item)
      const trustedInfo = trusted.username !== '' || trusted.password !== ''
      if (trusted.protocol !== 'https:' || trustedInfo || trusted.port !== '') return false
      if (!FIXED_HOSTS.has(trusted.hostname)) return false
      return trusted.href === url.href
    } catch {
      return false
    }
  })
}

export async function allowedFetch(
  url: string,
  init: RequestInit = {},
  trustedServiceUrls: readonly string[] = []
): Promise<Response> {
  if (!isAllowedOutbound(url, trustedServiceUrls)) throw new Error('blocked outbound')
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  return fetch(url, { ...init, signal, redirect: 'manual' })
}

export function callBinding(stub: PresenceStub, request: Request): Promise<Response> {
  return stub.fetch(request)
}
