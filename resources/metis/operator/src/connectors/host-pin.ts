/**
 * Host pin for catalog connectors (METIS-CONNECTOR-HOST-PINNING-P2-1).
 * Every exact host and suffix is read from CONNECTOR_CATALOG. This file has no host list of its own.
 */
import { CONNECTOR_CATALOG, type ConnectorCatalogEntry, type ConnectorField } from './catalog'
import type { ConnectorKind } from '../../../src/shared/operator-connectors'

export type PinView = { mode: 'customer' } | { mode: 'pinned'; exact: string[]; suffix: string[] }

const PLACEHOLDER = /\{(\w+)\}/g

function customerKind(entry: ConnectorCatalogEntry): boolean {
  return entry.fields.some((field) => field.key === 'baseUrl')
}

function unique(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/** WHATWG host, lowercased, IDN already in ASCII, one trailing dot removed. */
export function canonicalHost(raw: string): { ok: true; host: string } | { ok: false } {
  if (raw.includes('\\')) return { ok: false }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false }
  }
  if (url.protocol !== 'https:') return { ok: false }
  if (url.username || url.password) return { ok: false }
  if (url.port !== '' && url.port !== '443') return { ok: false }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const bare = host.replace(/^\[|\]$/g, '')
  if (bare.includes(':')) return { ok: false }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)) return { ok: false }
  return { ok: true, host }
}

function matches(host: string, pin: { exact: string[]; suffix: string[] }): boolean {
  if (pin.exact.includes(host)) return true
  return pin.suffix.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

function literalHost(template: string): string | null {
  if (template.includes('{')) {
    if (/^https:\/\/\{[^}]+\}\./i.test(template)) return null
    if (/^https:\/\/\{[^}]+\}(?=\/)/i.test(template)) return null
    if (/^\{[^}]+\}\//.test(template)) return null
  }
  const filled = template.replace(PLACEHOLDER, 'x')
  try {
    const url = new URL(filled)
    if (url.protocol !== 'https:') return null
    return url.hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return null
  }
}

function dottedSuffix(template: string): string | null {
  const match = /^https:\/\/\{[^}]+\}\.([^/?#]+)/i.exec(template)
  if (!match) return null
  return match[1].toLowerCase().replace(/\.$/, '')
}

function suffixFromField(field: ConnectorField): string | null {
  const placeholder = field.placeholder ?? ''
  if (placeholder.startsWith('https://')) {
    try {
      const host = new URL(placeholder).hostname.toLowerCase().replace(/\.$/, '')
      const labels = host.split('.')
      if (labels.length >= 3) return labels.slice(1).join('.')
    } catch {
      return null
    }
  }
  if (placeholder && field.help) {
    const escaped = placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const found = new RegExp(`${escaped}\\.((?:[a-z0-9-]+\\.)+[a-z]{2,})`, 'i').exec(field.help)
    if (found) return found[1].toLowerCase()
  }
  return null
}

function templatesOf(entry: ConnectorCatalogEntry): string[] {
  const out: string[] = []
  if (entry.probe?.kind === 'rest') out.push(entry.probe.url)
  if (entry.endpoint) out.push(entry.endpoint)
  if (entry.oauth) {
    if (entry.oauth.flow === 'auth-code') out.push(entry.oauth.authorizeUrl)
    out.push(entry.oauth.tokenUrl)
    for (const scope of entry.oauth.scopes) {
      if (scope.startsWith('https://') && !scope.includes('/auth/')) out.push(scope)
    }
  }
  return out
}

export function describePin(kind: string): PinView {
  const entry = CONNECTOR_CATALOG[kind as ConnectorKind]
  if (!entry) return { mode: 'pinned', exact: [], suffix: [] }
  if (customerKind(entry)) return { mode: 'customer' }
  const exact: string[] = []
  const suffix: string[] = []
  for (const template of templatesOf(entry)) {
    const dotted = dottedSuffix(template)
    if (dotted) suffix.push(dotted)
    const host = literalHost(template)
    if (host) exact.push(host)
    const whole = /^https:\/\/\{(\w+)\}(?=\/)/i.exec(template)
    if (whole && entry.oauth?.tenantField?.key === whole[1]) {
      for (const allowed of entry.oauth.tenantField.allowedValues ?? []) exact.push(allowed.toLowerCase())
    }
  }
  for (const field of entry.fields) {
    const fromField = suffixFromField(field)
    if (fromField) suffix.push(fromField)
  }
  for (const extra of entry.hostSuffixes ?? []) suffix.push(extra.toLowerCase())
  return { mode: 'pinned', exact: unique(exact), suffix: unique(suffix) }
}

/** Fail closed. Customer-host kinds are not given a vendor pin. */
export function catalogAllows(kind: string, rawUrl: string): boolean {
  const pin = describePin(kind)
  if (pin.mode === 'customer') return true
  if (pin.exact.length === 0 && pin.suffix.length === 0) return false
  const host = canonicalHost(rawUrl)
  if (!host.ok) return false
  return matches(host.host, pin)
}

/**
 * Workers `redirect: 'manual'` yields a 3xx, status 0, or type opaqueredirect.
 * Type is checked first: a 200 with that type is still a redirect, and status 0
 * is a separate check. `redirect: 'error'` throws TypeError (a network failure).
 */
export function manualRedirectStatus(res: Pick<Response, 'status' | 'type'>): number | null {
  if (res.type === 'opaqueredirect') return 302
  if (res.status === 0) return 302
  if (res.status >= 300 && res.status < 400) return res.status
  return null
}

/** The org URL and the scope host are the same host, and that host is one listed Dynamics suffix. */
export function dynamicsScopeAllowed(instanceUrl: string, scope: string): boolean {
  const org = canonicalHost(instanceUrl)
  const scopeHost = canonicalHost(scope)
  if (!org.ok || !scopeHost.ok) return false
  if (org.host !== scopeHost.host) return false
  const pin = describePin('dynamics365')
  if (pin.mode !== 'pinned') return false
  return pin.suffix.some((suffix) => org.host === suffix || org.host.endsWith(`.${suffix}`))
}
