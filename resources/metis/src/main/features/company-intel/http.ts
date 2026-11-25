/**
 * http.ts: the only way company intel reaches the network. https only, host by host: a host the source did not
 * name (or the egress policy refuses, or that is not a public name) is never contacted, and a redirect is checked again before it is followed.
 * The body is cut at a size cap. Any failure, refusal or timeout is a null answer, never a throw.
 */
import { INTEL_BODY_MAX_BYTES } from '@shared/live-coach/company-intel'

export interface FetchResponseLike {
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null
}
export type FetchLike = (
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: 'manual' | 'follow' | 'error' }
) => Promise<FetchResponseLike>

export type IntelHttp = (url: string, opts: { signal?: AbortSignal; maxBytes?: number; userAgent?: string }) => Promise<{ status: number; text: string } | null>

const MAX_REDIRECTS = 3
/** What every request says about itself. No cookie, no credential and no account of any kind. */
export const INTEL_HEADERS = { accept: 'application/json, application/rss+xml, application/xml, text/html;q=0.8', 'user-agent': 'Metis-CompanyIntel/1.0' } as const

async function readCapped(res: FetchResponseLike, max: number): Promise<string | null> {
  const reader = res.body?.getReader?.()
  if (!reader) {
    const all = await res.text()
    return all.length > max ? null : all
  }
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      size += value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      parts.push(value)
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/**
 * A host a source may only reach if it is a public name: never an address, `localhost` or a private suffix. Checked on
 * every hop, so a redirect from an allowed host to a service on this machine or this network is not followed.
 */
export function publicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (!h.includes('.') || h.includes(':') || /^[0-9.]+$/.test(h) || /^0x[0-9a-f]/.test(h)) return false
  return !/(^|\.)(localhost|local|internal|lan|localdomain|home\.arpa)$/.test(h)
}

export function createGuardedHttp(deps: { fetchFn: FetchLike; allow(host: string): boolean; maxBytes?: number }): IntelHttp {
  const max = deps.maxBytes ?? INTEL_BODY_MAX_BYTES
  return async (start, opts) => {
    try {
      let url = start
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const u = new URL(url)
        if (u.protocol !== 'https:' || u.username || u.password || !publicHost(u.hostname) || !deps.allow(u.hostname.toLowerCase())) return null
        const res = await deps.fetchFn(u.href, { ...(opts.signal ? { signal: opts.signal } : {}), headers: { ...INTEL_HEADERS, ...(opts.userAgent ? { 'user-agent': opts.userAgent } : {}) }, redirect: 'manual' })
        if (res.status >= 300 && res.status < 400) {
          const next = res.headers.get('location')
          if (!next) return null
          url = new URL(next, u).href
          continue
        }
        const body = await readCapped(res, opts.maxBytes ?? max)
        return body === null ? null : { status: res.status, text: body }
      }
      return null
    } catch {
      return null
    }
  }
}
