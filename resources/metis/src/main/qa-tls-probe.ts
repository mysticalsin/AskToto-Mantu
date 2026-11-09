/**
 * qa-tls-probe.ts — the QA-identity-only seam that lets the Windows acceptance harness read what the main process
 * reports for one real request made through a TLS-intercepting proxy (check `tls-inspection`).
 *
 * The harness already evaluates code in the main process through its loopback Node inspector. This module hands that
 * code one function, `globalThis.METIS_QA_TLS_PROBE(proxyPort, host)`, which makes a request with the app's own
 * undici stack and classifies a failure with the app's own `isTlsInspectionError` (the code behind the customer-facing
 * `tls_inspection` result). It returns codes and booleans only: no URL, header, body or certificate field.
 *
 * Invariants:
 * - Reached only under QA_IDENTITY_BUILD (install-proxy.ts), so the name below is compiled out of shipping bytes;
 *   scripts/lib/qa-fault-hook.mjs proves it on every package through QA_TLS_PROBE_GLOBAL.
 * - Loopback proxy only, one fixed https target host chosen by the harness, no credentials, no persisted state.
 */
import { ProxyAgent, fetch as undiciFetch } from 'undici'
import { isTlsInspectionError } from './features/custom-mcp/session'
import { installSystemCaTrust } from './net/system-ca'

/** The global name the harness calls; also the packaged-bytes marker scripts/lib/qa-fault-hook.mjs looks for. */
export const QA_TLS_PROBE_GLOBAL = 'METIS_QA_TLS_PROBE'

export interface QaTlsProbeResult {
  ok: boolean
  status: number | null
  /** The failing error's code (or name), clipped; null on success. */
  code: string | null
  /** True when the app's own classifier calls the failure a TLS-inspection trust error. */
  classifiedTlsInspection: boolean
}

function errorCode(e: unknown): string {
  for (let c: unknown = e, i = 0; c instanceof Error && i < 4; c = c.cause, i++) {
    const code = (c as { code?: unknown }).code
    if (typeof code === 'string' && code) return code.slice(0, 64)
  }
  return String((e as { name?: unknown } | null)?.name ?? 'error').slice(0, 64)
}

export async function qaTlsProbe(proxyPort: number, host: string): Promise<QaTlsProbeResult> {
  if (!Number.isInteger(proxyPort) || proxyPort <= 0 || proxyPort > 65535) throw new Error('bad proxy port')
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('bad host')
  installSystemCaTrust() // idempotent; the OS trust is deferred at boot, so make it available before measuring
  const dispatcher = new ProxyAgent({ uri: `http://127.0.0.1:${proxyPort}` })
  try {
    const response = await undiciFetch(`https://${host}/`, { dispatcher, signal: AbortSignal.timeout(30_000) })
    await response.body?.cancel()
    return { ok: true, status: response.status, code: null, classifiedTlsInspection: false }
  } catch (e) {
    return { ok: false, status: null, code: errorCode(e), classifiedTlsInspection: isTlsInspectionError(e) }
  } finally {
    await dispatcher.close().catch(() => {})
  }
}

export function installQaTlsProbe(target: Record<string, unknown> = globalThis as Record<string, unknown>): void {
  target[QA_TLS_PROBE_GLOBAL] = qaTlsProbe
}
