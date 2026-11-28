/**
 * POST a feedback report to the Operator the device is already enrolled with. No other host.
 * `deviceId` is the same hashed device id every other Operator call puts in the HMAC header.
 */
import type { FeedbackReport } from '@shared/feedback-contract'
import { operatorHmacHeaders } from '../../operator-hmac-sign'
import type { FeedbackSendAttempt } from './outbox'

export const FEEDBACK_SEND_TIMEOUT_MS = 30_000

export async function sendFeedback(
  payload: FeedbackReport,
  transport: { url: string; secret: string; deviceId: string },
  fetchImpl: typeof fetch
): Promise<FeedbackSendAttempt> {
  const body = JSON.stringify(payload)
  const url = `${transport.url.replace(/\/+$/, '')}/v1/feedback`
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...operatorHmacHeaders(transport.secret, transport.deviceId, body)
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(FEEDBACK_SEND_TIMEOUT_MS)
    })
    const result: FeedbackSendAttempt = { ok: response.ok, status: response.status }
    const retryAfterMs = response.status === 429 ? await readRetryAfter(response) : undefined
    if (retryAfterMs !== undefined) result.retryAfterMs = retryAfterMs
    return result
  } catch {
    return { ok: false, network: true }
  }
}

async function readRetryAfter(response: Response): Promise<number | undefined> {
  try {
    const json = (await response.json()) as { retryAfterMs?: unknown }
    return typeof json.retryAfterMs === 'number' && json.retryAfterMs >= 0 ? json.retryAfterMs : undefined
  } catch {
    return undefined
  }
}
