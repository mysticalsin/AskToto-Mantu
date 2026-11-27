import { redactSecrets } from '@shared/redact'

const DUST_BENIGN = new RegExp(
  [
    'expired_oauth_token',
    'valid authenticat\\w+ credentials?',
    'is not valid json',
    'failed parsing chunk',
    'failed processing event stream',
    'aborterror',
    'operation was aborted'
  ].join('|'),
  'i'
)

const STRIPPED = new Set([
  'rawText',
  'conversation',
  'message',
  'apiKey',
  'authorization',
  'Authorization',
  'access_token',
  'refresh_token',
  'token'
])

/** Remove a known credential and the recognised token shapes. Values shorter than 4 characters stay,
 *  matching the connector rule that skips secrets too short to scrub safely. */
export function scrubDustLogText(text: string, secret: string): string {
  if (!text) return text
  let out = redactSecrets(text)
  const trimmed = secret.trim()
  if (trimmed.length >= 4) out = out.split(trimmed).join('[redacted]')
  return out
}

function stripFields(value: unknown, seen: WeakSet<object>): unknown {
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  if (value instanceof Error) return `${value.name}: ${value.message}`
  if (Array.isArray(value)) return value.map((item) => stripFields(item, seen))
  const out: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (STRIPPED.has(key)) continue
    out[key] = stripFields(inner, seen)
  }
  return out
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return `${value.name}: ${value.message}`
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return '[unprintable]'
  }
}

/** One log line, or null when the line is expected client noise and must not be written. */
export function dustClientLogLine(args: unknown, message: unknown, secret: string): string | null {
  const blob = [stringify(message), stringify(stripFields(args, new WeakSet()))].filter(Boolean).join(' ')
  if (DUST_BENIGN.test(blob)) return null
  return scrubDustLogText(blob, secret)
}
