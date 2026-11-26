/** Test-only helpers for the CAP-41 claim protocol tests: a node:sqlite D1 over MEETING_CLAIM_MIGRATIONS. */
import { DatabaseSync } from 'node:sqlite'
import type { D1DatabaseLike } from './d1'
import {
  MEETING_CLAIM_MIGRATIONS,
  registerIntent,
  sessionKey,
  type OrgPolicy,
  type RegisterIntentInput,
  type RegisterIntentResult
} from './meeting-claims'
import { sqliteD1 } from './usage-test-kit'

export const T0 = 1_800_000_000_000
export const SEC = 1000

export interface Kit {
  raw: DatabaseSync
  db: D1DatabaseLike
}

export function meetingKit(): Kit {
  const raw = new DatabaseSync(':memory:')
  for (const stmt of MEETING_CLAIM_MIGRATIONS) raw.exec(stmt)
  return { raw, db: sqliteD1(raw) }
}

/** A synthetic but well-formed meeting key. */
export function mkey(n: number): string {
  return `m1:${String(n).padStart(43, 'A')}`
}

export const POLICY: OrgPolicy = { orgId: 'org-example', region: 'eu', meetingBotEnabled: true }

/** The stored session key (`<meeting key>@<org id>`) of a public meeting key; the default org is POLICY's. */
export function sk(meetingKey: string, orgId: string = POLICY.orgId): string {
  return sessionKey(meetingKey, orgId)
}

export function intentInput(over: Partial<RegisterIntentInput> & { userId: string; now: number }): RegisterIntentInput {
  return {
    meetingKey: mkey(1),
    provider: 'meet',
    deviceId: `device-${over.userId}`,
    displayName: `Name of ${over.userId}`,
    isOrganizer: false,
    delivery: 'vault',
    policy: POLICY,
    killSwitch: false,
    scheduledStartAt: T0,
    scheduledEndAt: T0 + 3_600_000,
    ...over
  }
}

export async function enrol(
  db: D1DatabaseLike,
  over: Partial<RegisterIntentInput> & { userId: string; now: number }
): Promise<string> {
  const r: RegisterIntentResult = await registerIntent(db, intentInput(over))
  if (!r.ok) throw new Error(`intent refused: ${r.reason}`)
  return r.claimId
}

export function rows<T = Record<string, unknown>>(raw: DatabaseSync, sql: string, ...params: unknown[]): T[] {
  return raw.prepare(sql).all(...(params as never[])) as T[]
}

export function one<T = Record<string, unknown>>(raw: DatabaseSync, sql: string, ...params: unknown[]): T | undefined {
  return raw.prepare(sql).get(...(params as never[])) as T | undefined
}
