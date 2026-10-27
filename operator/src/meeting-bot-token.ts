/**
 * CAP-41 bot credential: a short-lived HMAC token bound to ONE claim, minted by the dispatcher and verified by the
 * Worker with the `MEETING_BOT_SECRET` binding. The secret never appears in code or tests (tests inject their own).
 *
 *   token = "mb1." + claimId + "." + expiresAtSeconds + "." + hex(HMAC-SHA256(secret, "cap41-bot|" + claimId + "|" + exp))
 *
 * The token authorises only calls whose body names the same claim, so a stolen pod credential cannot touch another
 * meeting. Fencing still guards every write. The token is never logged and never echoed.
 */
import { hmacHex, timingSafeEqualHex } from './hmac'

export const BOT_TOKEN_MAX_TTL_MS = 6 * 60 * 60 * 1000
/** Clock skew tolerated between the minting dispatcher and the Worker. */
export const BOT_TOKEN_SKEW_MS = 60_000
/** A shorter secret makes tokens forgeable offline, so the credential is unavailable (503) until it is rotated. */
export const BOT_SECRET_MIN_BYTES = 32
const CLAIM_ID_SHAPE = /^[A-Za-z0-9-]{8,64}$/

export async function mintBotToken(
  secret: string,
  claimId: string,
  now: number,
  ttlMs = BOT_TOKEN_MAX_TTL_MS
): Promise<string> {
  if (!secret) throw new Error('bot secret not configured')
  if (!CLAIM_ID_SHAPE.test(claimId)) throw new Error('invalid claim id')
  const exp = Math.floor((now + Math.min(Math.max(ttlMs, 1000), BOT_TOKEN_MAX_TTL_MS)) / 1000)
  return `mb1.${claimId}.${exp}.${await hmacHex(secret, `cap41-bot|${claimId}|${exp}`)}`
}

export type BotTokenCheck = { ok: true; claimId: string } | { ok: false; status: 401 | 503; error: string }

export async function verifyBotToken(
  secret: string | undefined,
  header: string | null,
  now: number
): Promise<BotTokenCheck> {
  if (!secret || new TextEncoder().encode(secret).byteLength < BOT_SECRET_MIN_BYTES) {
    return { ok: false, status: 503, error: 'bot credential unavailable' }
  }
  const m = /^Bearer (mb1\.[A-Za-z0-9-]{8,64}\.\d{1,12}\.[0-9a-f]{64})$/.exec(header ?? '')
  if (!m) return { ok: false, status: 401, error: 'bot credential required' }
  const [, claimId, expRaw, sig] = m[1].split('.')
  const exp = Number(expRaw)
  if (!Number.isFinite(exp) || exp * 1000 < now) return { ok: false, status: 401, error: 'bot credential expired' }
  // A mis-set mint cannot grant a longer life than the maximum.
  if (exp * 1000 > now + BOT_TOKEN_MAX_TTL_MS + BOT_TOKEN_SKEW_MS)
    return { ok: false, status: 401, error: 'bot credential invalid' }
  const expected = await hmacHex(secret, `cap41-bot|${claimId}|${exp}`)
  if (!timingSafeEqualHex(expected, sig)) return { ok: false, status: 401, error: 'bot credential invalid' }
  return { ok: true, claimId }
}
