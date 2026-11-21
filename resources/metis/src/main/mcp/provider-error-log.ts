import { redactSecrets } from '@shared/redact'

const USERINFO = /([a-z][a-z0-9+.-]*:\/\/)([^\s/@]+):([^\s/@]+)@/gi
const BEARER = /\bBearer\s+\S+/gi
const SK = /\bsk-[A-Za-z0-9_-]*/gi
const STATUS = /\bHTTP\/\d(?:\.\d)?\s+(\d{3})\b|\bstatus(?:\s+code)?\s*[:=]\s*(\d{3})\b|^HTTP\s+(\d{3})\b/i

/** Class plus HTTP status, with secrets removed. The raw provider message is not logged. */
export function loggedProviderError(error: unknown): string {
  const name = error instanceof Error ? error.name : 'Error'
  const message = error instanceof Error ? error.message : String(error)
  const match = STATUS.exec(message)
  const http = match?.[1] || match?.[2] || match?.[3] || 'none'
  const scrubbed = redactSecrets(
    message.replace(USERINFO, '$1[redacted]@').replace(BEARER, 'Bearer [redacted]').replace(SK, '[redacted]')
  )
  return `${name} http=${http} ${scrubbed}`
}
