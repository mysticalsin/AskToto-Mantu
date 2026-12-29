import { execFileSyncNoShellOutput } from './infra/process/exec-file'
import { localKeystoreEnabled } from './secrets'

const SECURITY = '/usr/bin/security'
const TIMEOUT_MS = 2_000
const NAMES = ['METIS_AZURE_CLIENT_ID', 'METIS_AZURE_TENANT_ID', 'METIS_ALLOWED_DOMAIN'] as const
const OPTIONS = { shell: false as const, timeout: TIMEOUT_MS, windowsHide: true as const }

export interface KeychainAzureFields {
  clientId?: string
  tenantId?: string
  allowedDomain?: string
}

export type KeychainReader = (service: string) => string | null

let readerOverride: KeychainReader | null = null
let cached: KeychainAzureFields | null = null

export function setKeychainReaderForTests(reader: KeychainReader | null): void {
  readerOverride = reader
  cached = null
}

function skipped(): boolean {
  return process.platform !== 'darwin' || localKeystoreEnabled()
}

function clean(value: string | null): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/[\r\n]+$/g, '').trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function fieldsFrom(values: Array<string | null>): KeychainAzureFields {
  const domain = clean(values[2] ?? null)?.replace(/^@/, '')
  return {
    clientId: clean(values[0] ?? null),
    tenantId: clean(values[1] ?? null),
    allowedDomain: domain && domain.length > 0 ? domain : undefined
  }
}

function fromReader(read: KeychainReader): KeychainAzureFields {
  return fieldsFrom(
    NAMES.map((name) => {
      try {
        return read(name)
      } catch {
        return null
      }
    })
  )
}

function fromSecurity(): KeychainAzureFields {
  return fieldsFrom(
    NAMES.map((name) => {
      try {
        const result = execFileSyncNoShellOutput(SECURITY, ['find-generic-password', '-s', name, '-w'], OPTIONS)
        return result.ok ? result.stdout : null
      } catch {
        return null
      }
    })
  )
}

/** Remove an env or Keychain id from a renderer-facing error. Values shorter than 8 characters stay. */
export function redactSecretConfig(text: string, secret: { clientId: string; tenantId: string }): string {
  let out = text
  for (const value of [secret.clientId, secret.tenantId]) {
    if (value.length < 8) continue
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(escaped, 'gi'), '[redacted]')
  }
  return out
}

/** Renderer text for a failed sign-in. File sources keep the message. Env and Keychain ids are removed. */
export function signInFailureText(
  fileSource: boolean,
  error: unknown,
  secret: { clientId: string; tenantId: string }
): string {
  const raw = error instanceof Error ? error.message : String(error)
  return fileSource ? raw : redactSecretConfig(raw, secret)
}

/**
 * Login Keychain ids, once per process. The Electron main process reads them on this call so the first
 * authStatus sees them. A test worker does not spawn. An empty read stays cached.
 */
export function readKeychainAzure(): KeychainAzureFields {
  if (skipped()) return {}
  if (readerOverride) {
    if (!cached) cached = fromReader(readerOverride)
    return cached
  }
  if (cached) return cached
  if (process.type !== 'browser') return {}
  try {
    cached = fromSecurity()
  } catch {
    cached = {}
  }
  return cached
}
