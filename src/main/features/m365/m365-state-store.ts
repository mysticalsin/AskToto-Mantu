/**
 * Local Microsoft 365 research state (CAP-30): whether the owner connected the source and which allowlisted scope
 * NAMES were granted. Nothing else is ever written (no token, tenant, account or user id): the file is
 * `{connected, grantedScopes, updatedAt}` and a file with any other key is read as not connected. Tokens stay in the
 * encrypted MSAL cache. The data-rights eraser removes this file whole (inventory row `m365-research`).
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { assertAllowedM365Scope } from './scopes'

export const M365_STATE_FILE = 'm365-research.json'
/** A crash between writeFile and rename leaves this; the inventory row and the eraser name it too. */
export const M365_STATE_TMP_FILE = 'm365-research.json.tmp'

export interface M365State {
  connected: boolean
  grantedScopes: string[]
  updatedAt: number
}

export interface M365StateStore {
  read(): Promise<M365State>
  write(grantedScopes: readonly string[]): Promise<void>
  clear(): Promise<void>
}

const NOT_CONNECTED = (): M365State => ({ connected: false, grantedScopes: [], updatedAt: 0 })

function allowed(raw: readonly unknown[]): string[] {
  const out = new Set<string>()
  for (const s of raw) {
    if (typeof s !== 'string') continue
    try {
      assertAllowedM365Scope(s)
      out.add(s)
    } catch {
      /* not on the allowlist: never persisted */
    }
  }
  return [...out]
}

export function createM365StateStore(file: string, now: () => number = Date.now): M365StateStore {
  return {
    async read() {
      try {
        const v = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        const keys = Object.keys(v).sort().join(',')
        if (keys !== 'connected,grantedScopes,updatedAt') return NOT_CONNECTED()
        if (typeof v.connected !== 'boolean' || !Array.isArray(v.grantedScopes)) return NOT_CONNECTED()
        if (typeof v.updatedAt !== 'number' || !Number.isFinite(v.updatedAt)) return NOT_CONNECTED()
        return { connected: v.connected, grantedScopes: allowed(v.grantedScopes), updatedAt: v.updatedAt }
      } catch {
        return NOT_CONNECTED()
      }
    },
    async write(grantedScopes) {
      const state: M365State = { connected: true, grantedScopes: allowed(grantedScopes), updatedAt: now() }
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, JSON.stringify(state), { mode: 0o600 })
      await rename(tmp, file)
    },
    async clear() {
      await rm(file, { force: true })
      await rm(`${file}.tmp`, { force: true })
    }
  }
}
