import * as nodeTls from 'node:tls'
import { mainLog } from '../logger'

/**
 * Make the main process' Node networking (global fetch/undici, https, ws) trust the operating-system certificate
 * store IN ADDITION to the bundled roots.
 *
 * Chromium (renderer, session.fetch) already trusts the OS store, but Node ships only Mozilla's roots. Behind a
 * corporate TLS-inspection proxy whose enterprise root CA sits in the Windows LocalMachine Root store or the macOS
 * System keychain, every Operator, licence, provider and model-download call from the main process therefore failed
 * with UNABLE_TO_GET_ISSUER_CERT_LOCALLY / SELF_SIGNED_CERT_IN_CHAIN while the UI looked healthy.
 *
 * Electron's fuses disable NODE_OPTIONS, so NODE_USE_SYSTEM_CA / --use-system-ca cannot be relied on; this is the
 * programmatic equivalent: tls.setDefaultCACertificates(default roots + system roots).
 *
 * Guarantees:
 *   - Additive only. The roots Node already trusts (bundled, plus anything NODE_EXTRA_CA_CERTS added) are always kept
 *     and listed first; nothing is ever removed.
 *   - Only the process-wide DEFAULT changes. A connection that passes its own `ca` / `checkServerIdentity` (the
 *     way certificate pinning is done) keeps verifying against exactly that, so adding system roots can never let an
 *     intercepting CA satisfy a pin. No such pin exists in src/main today; system-ca.pinning.test.ts keeps it that way
 *     until a reviewer signs a new one off.
 *   - Fail-safe. A Node without the API, an empty store or a throwing store leaves the bundled roots untouched and logs
 *     once. It never throws and never blocks boot.
 *   - Content-free. Only counts and a status word are logged, never a subject, issuer or certificate body.
 */
export type SystemCaStatus = 'installed' | 'no-system-roots' | 'unsupported' | 'failed'

export interface SystemCaOutcome {
  status: SystemCaStatus
  /** Roots the OS store contributed that Node did not already trust. */
  added: number
  /** Roots in the OS store. */
  system: number
}

/** The slice of node:tls this module needs; injectable so tests never touch the real store. */
export interface TlsTrustApi {
  getCACertificates?: (type?: 'default' | 'system' | 'bundled' | 'extra') => string[]
  setDefaultCACertificates?: (certs: string[]) => void
}

let outcome: SystemCaOutcome | null = null
let installGeneration = 0

function record(next: SystemCaOutcome, message: string, warn: boolean): SystemCaOutcome {
  outcome = next
  if (next.status === 'installed') installGeneration += 1
  if (warn) mainLog.warn(message, { status: next.status })
  else mainLog.info(message, { status: next.status, system: next.system, added: next.added })
  return next
}

/** Idempotent: the first call decides, later calls return the same outcome without touching tls or the log. */
export function installSystemCaTrust(api: TlsTrustApi = nodeTls as unknown as TlsTrustApi): SystemCaOutcome {
  if (outcome) return outcome
  try {
    const { getCACertificates, setDefaultCACertificates } = api
    if (typeof getCACertificates !== 'function' || typeof setDefaultCACertificates !== 'function') {
      return record(
        { status: 'unsupported', added: 0, system: 0 },
        '[net] this runtime cannot load OS root certificates; keeping bundled roots only',
        true
      )
    }
    const base = getCACertificates.call(api, 'default')
    const system = getCACertificates.call(api, 'system')
    if (system.length === 0) {
      return record(
        { status: 'no-system-roots', added: 0, system: 0 },
        '[net] the OS certificate store returned no roots; keeping bundled roots only',
        true
      )
    }
    const known = new Set(base)
    const extra = system.filter((pem) => !known.has(pem))
    setDefaultCACertificates.call(api, [...base, ...extra])
    return record(
      { status: 'installed', added: extra.length, system: system.length },
      '[net] main-process TLS now also trusts the OS certificate store',
      false
    )
  } catch {
    // The error text can carry store details; a status word is all the log needs.
    return record(
      { status: 'failed', added: 0, system: 0 },
      '[net] could not load OS root certificates; keeping bundled roots only',
      true
    )
  }
}

/** True once installSystemCaTrust has decided (any status): the OS store is not read again. */
export function isSystemCaTrustSettled(): boolean {
  return outcome !== null
}

/** Counts OS-trust installs that changed the trust (0 or 1); lets a request tell the trust changed while it was in flight. */
export function systemCaTrustGeneration(): number {
  return installGeneration
}

/** Test seam: forget the recorded outcome. */
export function resetSystemCaTrustForTests(): void {
  outcome = null
  installGeneration = 0
}
