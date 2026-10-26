/**
 * Test-only helpers for CAP-41 route-level tests: a Worker `Env` over node:sqlite D1, signed seat calls (device HMAC),
 * bot calls (per-claim bearer) and a recording fake `Mailer`. Shared by the operator route tests and the meeting-bot
 * end-to-end scenarios, so both drive the same real `handleRequest`.
 */
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../src/shared/operator-hmac'
import { sha256Hex } from './crypto'
import { hmacHex } from './hmac'
import { handleRequest, type Env } from './index'
import { meetingKit, type Kit } from './meeting-claims-test-kit'
import { mintBotToken } from './meeting-bot-token'
import type { MailMessage, MailResult, Mailer } from './meeting-delivery'
import { memoryStore, type OperatorStore } from './store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_OWNER_EMAIL, TEST_PROMPT_KEY, TEST_VAULT_KEY } from './test-fixtures'

export const ROUTE_BOT_SECRET = 'test-only-bot-secret-0000000000000009'
export const ROUTE_NOW = 1_725_000_000_000

export interface RouteWorld {
  kit: Kit
  store: OperatorStore
  env: Env
  mailer: FakeMailer
}

/** Records every message; can be told to fail the next sends. Contains no network code. */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = []
  failNext = 0
  throwNext = 0
  async send(message: MailMessage): Promise<MailResult> {
    if (this.throwNext > 0) {
      this.throwNext--
      throw new Error('transport down')
    }
    if (this.failNext > 0) {
      this.failNext--
      return { ok: false, error: 'transient' }
    }
    this.sent.push(message)
    return { ok: true }
  }
}

export function routeWorld(over: Partial<Env> = {}): RouteWorld {
  const kit = meetingKit()
  const store = memoryStore()
  const env: Env = {
    DB: kit.db,
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OWNER_EMAILS: TEST_OWNER_EMAIL,
    MEETING_BOT_SECRET: ROUTE_BOT_SECRET,
    ...over
  }
  return { kit, store, env, mailer: new FakeMailer() }
}

export async function enableOrgSwitch(w: Pick<RouteWorld, 'store'>, patch: Record<string, unknown> = {}, now = ROUTE_NOW): Promise<void> {
  await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true, ...patch }), 'test', now)
}

/** A seat with a verified address: the claim's user id becomes that address (as in production). */
export async function addSeat(w: Pick<RouteWorld, 'store'>, deviceId: string, verifiedEmail: string | null, now = ROUTE_NOW): Promise<void> {
  await w.store.upsertSeat({
    device_id: deviceId,
    seat_hash: `seat-${deviceId}`,
    os: 'darwin',
    app_version: '2.12.0',
    first_seen: now,
    last_seen: now,
    country: null,
    city: null,
    lat: null,
    lon: null,
    last_index_at: null,
    hostname: null,
    sso_email: null,
    license: null,
    sso_verified_email: verifiedEmail
  })
}

/** Devices named like this are never given a verified identity (the unverified-seat tests). */
export const UNVERIFIED_DEVICE_PREFIX = 'device-unverified'

/** The verified address a test seat gets when it was not registered explicitly: one distinct person per device. */
export const defaultIdentity = (device: string): string => `${device}@example.test`

export async function seatRequest(
  w: Pick<RouteWorld, 'store' | 'env'>,
  method: 'GET' | 'POST',
  path: string,
  device: string,
  body?: unknown,
  now = ROUTE_NOW
): Promise<Response> {
  if (!device.startsWith(UNVERIFIED_DEVICE_PREFIX) && !(await w.store.getSeat(device))) {
    await addSeat(w, device, defaultIdentity(device), now)
  }
  const bodyText = method === 'GET' ? '' : body === undefined ? '' : JSON.stringify(body)
  const nonce = `n-${Math.random().toString(16).slice(2)}`
  const sig = await hmacHex(TEST_INGEST_SECRET, ingestCanonical(String(now), nonce, device, await sha256Hex(bodyText)))
  const req = new Request(`https://operator.test${path}`, {
    method,
    headers: {
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      [OPERATOR_HMAC_HEADERS.ts]: String(now),
      [OPERATOR_HMAC_HEADERS.nonce]: nonce,
      [OPERATOR_HMAC_HEADERS.device]: device,
      [OPERATOR_HMAC_HEADERS.sig]: sig
    },
    body: method === 'GET' ? undefined : bodyText
  })
  return handleRequest(req, w.env, {}, { store: w.store, now })
}

export async function botRequest(
  w: Pick<RouteWorld, 'store' | 'env'> & { mailer?: Mailer | null },
  action: string,
  claimId: string,
  body: Record<string, unknown>,
  now = ROUTE_NOW,
  token?: string | null
): Promise<Response> {
  const bearer = token === undefined ? await mintBotToken(ROUTE_BOT_SECRET, claimId, now) : token
  const req = new Request(`https://operator.test/v1/meeting-bot/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ claimId, ...body })
  })
  return handleRequest(req, w.env, {}, { store: w.store, now, meetingMailer: w.mailer ?? null })
}
