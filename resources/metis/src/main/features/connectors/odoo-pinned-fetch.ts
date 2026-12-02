/**
 * One pinned fetch for an Odoo JSON-RPC read. Uses the MCP session lookup and the same route
 * dispatcher. The hostname is resolved once; later requests in the read dial that address.
 */
import type { LookupFunction } from 'node:net'
import { routeDispatcher } from '../../net/install-proxy'
import { sessionLookup } from '../../mcp/mcpClient'

export const odooDialedAddress = Symbol.for('metis.odoo.dialedAddress')

type DialRow = { address: string; family: number }

function dialAddress(lookup: LookupFunction, hostname: string): Promise<string> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { all: true }, (error, addresses) => {
      if (error) {
        reject(error)
        return
      }
      const list = (Array.isArray(addresses) ? addresses : []) as DialRow[]
      const chosen = list.find((row) => row.family === 4) ?? list[0]
      if (!chosen?.address) {
        reject(new Error('Network error reaching the server.'))
        return
      }
      resolve(chosen.address)
    })
  })
}

export function createOdooPinnedFetch(inner: typeof fetch): {
  fetch: typeof fetch
  close: () => Promise<void>
} {
  const lookup = sessionLookup()
  const dispatcher = routeDispatcher(lookup)
  const known = new Map<string, string>()
  const fetchImpl: typeof fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    if (url.protocol !== 'https:') throw new Error('Only an https Odoo server URL can be used.')
    let address = known.get(url.hostname)
    if (!address) {
      try {
        address = await dialAddress(lookup, url.hostname)
      } catch {
        throw new Error('Network error reaching the server.')
      }
      known.set(url.hostname, address)
    }
    const next = {
      ...init,
      dispatcher: dispatcher as unknown as NonNullable<RequestInit['dispatcher']>,
      [odooDialedAddress]: address
    } as RequestInit
    return inner(raw, next)
  }
  return {
    fetch: fetchImpl,
    close: async () => {
      await Promise.resolve(dispatcher.destroy()).catch(() => undefined)
    }
  }
}
