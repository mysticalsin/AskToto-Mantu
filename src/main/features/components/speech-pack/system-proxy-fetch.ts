/**
 * The transport for speech model downloads. Node `fetch` takes its proxy from one probe for another host, so a PAC
 * file that routes the model host differently broke the download. `net.request` resolves the system proxy for the URL
 * it is given. It is used instead of `net.fetch` because `net.fetch` throws on `redirect: 'manual'`, and download.ts
 * must see every redirect to check it before following.
 */
import { Readable } from 'node:stream'
import type { ClientRequest, ClientRequestConstructorOptions, IncomingMessage } from 'electron'
import { isEgressHostAllowed, notifyEgressBlocked } from '../../../net/egress-policy'
import { detectProxyFromEnv } from '../../../net/proxy-url'
import { SpeechPackError } from './errors'

export interface SystemProxyFetchDeps {
  /** `net.request` from Electron. */
  request: (options: ClientRequestConstructorOptions) => ClientRequest
  env?: NodeJS.ProcessEnv
  /** Used when the environment names a proxy: the main-process fetch already honours it, including NO_PROXY. */
  envFetch?: typeof fetch
}

/** A GET-only `fetch` that never follows redirects: a 3xx comes back with its `location`, as download.ts expects. */
export function createSystemProxyFetch(deps: SystemProxyFetchDeps): typeof fetch {
  return async (input, init) => {
    if (detectProxyFromEnv(deps.env ?? process.env)) return (deps.envFetch ?? globalThis.fetch)(input, init)
    const url = String(input)
    const host = new URL(url).hostname
    if (!isEgressHostAllowed(host)) {
      notifyEgressBlocked(host, 'chromium')
      throw new SpeechPackError('http', `${host} is not in the managed egress allowlist`)
    }
    const signal = init?.signal
    signal?.throwIfAborted()
    return new Promise<Response>((resolve, reject) => {
      const request = deps.request({
        url,
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        headers: init?.headers as Record<string, string> | undefined
      })
      let response: IncomingMessage | null = null
      // Electron calls these from events: an exception there would leave the download waiting for its timeout.
      const settle = (build: () => Response): void => {
        try {
          resolve(build())
        } catch (error) {
          request.abort()
          ;(response as unknown as Readable | null)?.destroy()
          reject(error)
        }
      }
      const abort = (): void => {
        request.abort()
        // Aborting the request does not end a body already being read, so the idle timeout would hang on it.
        ;(response as unknown as Readable | null)?.destroy(signal?.reason as Error)
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', abort, { once: true })
      request.on('redirect', (status, _method, location) => {
        request.abort()
        settle(() => new Response(null, { status, headers: { location } }))
      })
      request.on('response', (incoming) => {
        response = incoming
        settle(() => {
          const headers = new Headers()
          for (const [name, value] of Object.entries(incoming.headers)) headers.set(name, String(value))
          const body = Readable.toWeb(incoming as unknown as Readable) as ReadableStream<Uint8Array>
          return new Response(body, { status: incoming.statusCode, headers })
        })
      })
      request.on('error', (error) => {
        // Chromium names the refusal only in the message (net::ERR_...); the audit trail reads `code`.
        reject(Object.assign(error, { code: /net::(ERR_[A-Z_]+)/.exec(error.message)?.[1] }))
      })
      request.end()
    })
  }
}
