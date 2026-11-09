/**
 * Test-only helpers for CAP-41 route-level tests: a Worker `Env` over node:sqlite D1, signed seat calls (device HMAC),
 * bot calls (per-claim bearer) and a recording fake `Mailer`. Shared by the operator route tests and the meeting-bot
 * end-to-end scenarios, so both drive the same real `handleRequest`.
 */
import { ingestCanonical, OPERATOR_HMAC_HEADERS, OPERATOR_LICENSE_HEADER } from '../../src/shared/operator-hmac'
import { hmacSha256B64url, operatorLicenseCanonical, operatorLicenseLast4 } from '../../src/shared/operator-license'
import { sha256Hex } from './crypto'
import { hmacHex } from './hmac'
import { handleRequest, type Env } from './index'
import { meetingKit, type Kit } from './meeting-claims-test-kit'
import { mintBotToken } from './meeting-bot-token'
import type { MailMessage, MailResult, Mailer } from './meeting-delivery'
import { memoryStore, type OperatorStore } from './store'
import {
  TEST_ADMIN_EMAILS,
  TEST_INGEST_SECRET,
  TEST_ROOT_SECRET,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_VAULT_KEY
} from './test-fixtures'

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
    OPERATOR_ROOT_SECRET: TEST_ROOT_SECRET,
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

export async function enableOrgSwitch(
  w: Pick<RouteWorld, 'store'>,
  patch: Record<string, unknown> = {},
  now = ROUTE_NOW
): Promise<void> {
  await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true, ...patch }), 'test', now)
}

/** A seat with a verified address: the claim's user id becomes that address (as in production). */
export async function addSeat(
  w: Pick<RouteWorld, 'store'>,
  deviceId: string,
  verifiedEmail: string | null,
  now = ROUTE_NOW
): Promise<void> {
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
export const defaultIdentity = (device: string): string =>
  // `device-ada-example-0001` is Ada Example: the announced name is derived from the verified address on the server.
  `${device
    .replace(/^device-/, '')
    .replace(/-\d+$/, '')
    .replace(/-/g, '.')}@example.test`

const seatLicenses = new WeakMap<OperatorStore, Map<string, string>>()

/** A per-device licence for the seat (issued row + seat.license_jti), minted once per store and device. */
export async function seatLicense(w: Pick<RouteWorld, 'store'>, device: string, now: number): Promise<string> {
  let byDevice = seatLicenses.get(w.store)
  if (!byDevice) {
    byDevice = new Map()
    seatLicenses.set(w.store, byDevice)
  }
  const known = byDevice.get(device)
  if (known) return known
  const jti = (await sha256Hex(`seat-license:${device}`)).slice(0, 16)
  // Long-lived on purpose: some scenarios run years after the shared test clock (the verifier only checks expiry).
  const iat = Math.floor(now / 1000)
  const exp = iat + 10 * 365 * 24 * 60 * 60
  const canonical = operatorLicenseCanonical(jti, iat, exp)
  const token = `${canonical}.${await hmacSha256B64url(TEST_INGEST_SECRET, canonical)}`
  await w.store.putIssuedLicense({
    jti,
    iat,
    exp,
    key_hash: await sha256Hex(token),
    last4: operatorLicenseLast4(token),
    days: 365,
    revoked: 0,
    created_at: now,
    created_by: 'test-operator'
  })
  const seat = await w.store.getSeat(device)
  if (seat) await w.store.upsertSeat({ ...seat, license_jti: jti })
  byDevice.set(device, token)
  return token
}

async function signedSeatRequest(
  w: Pick<RouteWorld, 'store' | 'env'>,
  mode: 'licensed' | 'legacy',
  method: 'GET' | 'POST',
  path: string,
  device: string,
  body: unknown,
  now: number
): Promise<Response> {
  if (!(await w.store.getSeat(device))) {
    await addSeat(w, device, device.startsWith(UNVERIFIED_DEVICE_PREFIX) ? null : defaultIdentity(device), now)
  }
  const token = mode === 'licensed' ? await seatLicense(w, device, now) : null
  const bodyText = method === 'GET' ? '' : body === undefined ? '' : JSON.stringify(body)
  const nonce = `n-${Math.random().toString(16).slice(2)}`
  const sig = await hmacHex(
    token ?? TEST_INGEST_SECRET,
    ingestCanonical(String(now), nonce, device, await sha256Hex(bodyText))
  )
  const req = new Request(`https://operator.test${path}`, {
    method,
    headers: {
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      ...(token ? { [OPERATOR_LICENSE_HEADER]: token } : {}),
      [OPERATOR_HMAC_HEADERS.ts]: String(now),
      [OPERATOR_HMAC_HEADERS.nonce]: nonce,
      [OPERATOR_HMAC_HEADERS.device]: device,
      [OPERATOR_HMAC_HEADERS.sig]: sig
    },
    body: method === 'GET' ? undefined : bodyText
  })
  return handleRequest(req, w.env, {}, { store: w.store, now })
}

/** A seat call signed with the device's own licence (the only credential the meeting routes accept). */
export function seatRequest(
  w: Pick<RouteWorld, 'store' | 'env'>,
  method: 'GET' | 'POST',
  path: string,
  device: string,
  body?: unknown,
  now = ROUTE_NOW
): Promise<Response> {
  return signedSeatRequest(w, 'licensed', method, path, device, body, now)
}

/** A seat call signed with the legacy fleet secret only (no licence): the meeting routes must refuse it. */
export function legacySeatRequest(
  w: Pick<RouteWorld, 'store' | 'env'>,
  method: 'GET' | 'POST',
  path: string,
  device: string,
  body?: unknown,
  now = ROUTE_NOW
): Promise<Response> {
  return signedSeatRequest(w, 'legacy', method, path, device, body, now)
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
  // A bot declares the region of its pod when it acquires (CAP41-H1 EU); tests default to the EU deployment.
  const payload = action === 'acquire' ? { region: 'eu', ...body } : body
  const req = new Request(`https://operator.test/v1/meeting-bot/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ claimId, ...payload })
  })
  return handleRequest(req, w.env, {}, { store: w.store, now, meetingMailer: w.mailer ?? null })
}
