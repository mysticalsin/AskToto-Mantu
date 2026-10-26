/**
 * CAP-41 Operator client (desktop side): the four seat routes under `/v1/meetings/*`, device-HMAC signed with the same
 * helper every other Operator call uses (`operatorHmacHeaders`). It returns typed outcomes and never throws. The join
 * URL is sent in the intent body only; no URL, claim id or credential reaches a log line or an error value.
 */
import {
  MeetingPackageSchema,
  PackageAckResponseSchema,
  PackageFetchResponseSchema,
  PackageListResponseSchema,
  type MeetingPackage,
  type PackageListResponse
} from '@shared/meeting-participant/package'
import {
  IntentResponseSchema,
  RefusalResponseSchema,
  StatusResponseSchema,
  type MeetingParticipantRefusal,
  MEETING_PARTICIPANT_REFUSALS
} from '@shared/meeting-participant/ipc'
import type { MeetingParticipantDelivery } from '@shared/meeting-participant-settings'
import { operatorHmacHeaders } from '../../operator-hmac-sign'

const TIMEOUT_MS = 15_000
const MAX_RESPONSE_CHARS = 16 * 1024
/** A notes package carries the transcript, so its answer may be large; still bounded. */
const MAX_PACKAGE_RESPONSE_CHARS = 4 * 1024 * 1024

export interface MeetingClientConnection {
  baseUrl: string
  secret: string
  deviceId: string
}

export interface IntentPayload {
  joinUrl: string
  iCalUId?: string
  recurringInstanceStart?: string | number
  isOrganizer: boolean
  optIn: true
  delivery: MeetingParticipantDelivery
  displayName: string
  scheduledStartAt?: number
  scheduledEndAt?: number
}

export type ClientOutcome<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'refused'; reason: MeetingParticipantRefusal }
  | { kind: 'gone' }
  | { kind: 'unavailable' }

type Intent = ReturnType<typeof IntentResponseSchema.parse>
type Status = ReturnType<typeof StatusResponseSchema.parse>

function refusalFrom(reason: string | undefined, httpStatus: number): MeetingParticipantRefusal {
  if ((MEETING_PARTICIPANT_REFUSALS as readonly string[]).includes(reason ?? '')) return reason as MeetingParticipantRefusal
  return httpStatus >= 500 ? 'unavailable' : 'invalid'
}

export class OperatorMeetingClient {
  constructor(
    private readonly connection: MeetingClientConnection,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {}

  intent(payload: IntentPayload): Promise<ClientOutcome<Intent>> {
    return this.call('POST', '/v1/meetings/intent', payload, IntentResponseSchema)
  }

  status(claimId: string): Promise<ClientOutcome<Status>> {
    return this.call('GET', `/v1/meetings/status?claimId=${encodeURIComponent(claimId)}`, undefined, StatusResponseSchema)
  }

  withdraw(claimId: string): Promise<ClientOutcome<{ ok: true }>> {
    return this.call('POST', '/v1/meetings/withdraw', { claimId }, null)
  }

  /** The user's stop-and-delete request for the whole meeting. */
  deleteMeeting(claimId: string): Promise<ClientOutcome<{ ok: true }>> {
    return this.call('POST', '/v1/meetings/objection', { claimId }, null)
  }

  /** Pending notes packages for this device (vault delivery). Ids only; no content. */
  listPackages(): Promise<ClientOutcome<PackageListResponse>> {
    return this.call('GET', '/v1/meetings/packages', undefined, PackageListResponseSchema)
  }

  async fetchPackage(packageId: string): Promise<ClientOutcome<MeetingPackage>> {
    const out = await this.call(
      'GET',
      `/v1/meetings/package?id=${encodeURIComponent(packageId)}`,
      undefined,
      PackageFetchResponseSchema,
      MAX_PACKAGE_RESPONSE_CHARS
    )
    if (out.kind !== 'ok') return out
    // The id in the body must be the id asked for; anything else is not this package.
    const pkg = MeetingPackageSchema.safeParse(out.data.package)
    return pkg.success && pkg.data.packageId === packageId ? { kind: 'ok', data: pkg.data } : { kind: 'unavailable' }
  }

  /** The package is filed locally: the Operator deletes its copy. Repeating is harmless. */
  ackPackage(packageId: string): Promise<ClientOutcome<{ ok: true; alreadyAcked: boolean }>> {
    return this.call('POST', '/v1/meetings/package/ack', { id: packageId }, PackageAckResponseSchema)
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } } | null,
    maxChars: number = MAX_RESPONSE_CHARS
  ): Promise<ClientOutcome<T>> {
    const bodyText = method === 'GET' ? '' : JSON.stringify(body)
    try {
      const res = await this.fetchImpl(`${this.connection.baseUrl}${path}`, {
        method,
        headers: {
          ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
          ...operatorHmacHeaders(this.connection.secret, this.connection.deviceId, bodyText, this.now())
        },
        body: method === 'GET' ? undefined : bodyText,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      const declared = Number(res.headers.get('content-length'))
      if (Number.isSafeInteger(declared) && declared > maxChars) return { kind: 'unavailable' }
      const text = await res.text()
      if (text.length > maxChars) return { kind: 'unavailable' }
      let raw: unknown = null
      try {
        raw = JSON.parse(text)
      } catch {
        return { kind: 'unavailable' }
      }
      if (res.status === 404) return { kind: 'gone' }
      if (res.ok) {
        if (!schema) return { kind: 'ok', data: { ok: true } as T }
        const parsed = schema.safeParse(raw)
        return parsed.success ? { kind: 'ok', data: parsed.data } : { kind: 'unavailable' }
      }
      const refusal = RefusalResponseSchema.safeParse(raw)
      return { kind: 'refused', reason: refusalFrom(refusal.success ? refusal.data.reason : undefined, res.status) }
    } catch {
      return { kind: 'unavailable' }
    }
  }
}
