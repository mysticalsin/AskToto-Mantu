/**
 * CAP-41 export omission (P3): when the person's Operator-side record cannot be fetched, the data export must say so in
 * its manifest instead of silently leaving the section out. A seat with no managed connection, or one the Operator holds
 * nothing for, is not an omission. Synthetic data only.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDataExport, type DataExportDeps, type ExportDirectoryRequest } from '../features/data-rights/data-export'
import { OperatorMeetingClient } from '../features/meeting-participant/client'
import { MeetingParticipantService } from '../features/meeting-participant/service'
import { operatorMeetingExport } from './data-rights-export-records'

const NOW = 1_800_000_000_000
const reply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const client = (f: unknown) =>
  new OperatorMeetingClient(
    {
      baseUrl: 'https://operator.test',
      secret: 'test-only-seat-secret-for-client-tests',
      deviceId: 'device-ada-example-0001'
    },
    f as typeof fetch,
    () => NOW
  )
const service = (c: OperatorMeetingClient | null) =>
  new MeetingParticipantService({
    settings: () => ({ meetingParticipantOptIn: false, meetingParticipantDelivery: 'vault' }),
    client: () => c,
    now: () => NOW
  })
const good = () => vi.fn(async () => reply(200, { ok: true, claims: [], deliveries: [], audit: [] }))

describe('service.exportServerOutcome', () => {
  it('tells apart ok, nothing held, not configured and failed', async () => {
    expect(await service(client(good())).exportServerOutcome()).toEqual({
      status: 'ok',
      data: { claims: [], deliveries: [], audit: [] }
    })
    expect(
      await service(
        client(vi.fn(async () => reply(403, { ok: false, reason: 'identity_unverified' })))
      ).exportServerOutcome()
    ).toEqual({ status: 'nothing' })
    expect(await service(null).exportServerOutcome()).toEqual({ status: 'not-configured' })
    expect(await service(client(vi.fn(async () => reply(500, { ok: false })))).exportServerOutcome()).toEqual({
      status: 'failed'
    })
    const offline = vi.fn(async () => {
      throw new Error('offline')
    })
    expect(await service(client(offline)).exportServerOutcome()).toEqual({ status: 'failed' })
  })
})

describe('operatorMeetingExport', () => {
  it('a fetched record is exported and nothing is omitted', async () => {
    const out = await operatorMeetingExport(service(client(good())), () => NOW)
    expect(out.omitted).toBe(false)
    expect(out.records).toHaveLength(1)
    expect(out.records[0]).toMatchObject({ store: 'participant-notes', name: 'operator-meeting-data' })
  })

  it('an unreachable Operator is reported as omitted, never as an empty success', async () => {
    const out = await operatorMeetingExport(service(client(vi.fn(async () => reply(500, { ok: false })))), () => NOW)
    expect(out).toEqual({ records: [], omitted: true })
    const throwing = { exportServerOutcome: async () => Promise.reject(new Error('boom')) }
    expect(await operatorMeetingExport(throwing, () => NOW)).toEqual({ records: [], omitted: true })
  })

  it('no managed connection, or nothing held, is not an omission', async () => {
    expect(await operatorMeetingExport(service(null), () => NOW)).toEqual({ records: [], omitted: false })
    const unverified = vi.fn(async () => reply(403, { ok: false, reason: 'identity_unverified' }))
    expect(await operatorMeetingExport(service(client(unverified)), () => NOW)).toEqual({ records: [], omitted: false })
  })
})

describe('data export manifest', () => {
  function build(over: Partial<DataExportDeps> = {}) {
    const requests: ExportDirectoryRequest[] = []
    const deps: DataExportDeps = {
      listMeetingFiles: async () => [],
      readMeeting: async () => ({ status: 'unreadable' }),
      extraRecords: async () => [],
      exportDirectory: async (request) => {
        requests.push(request)
        return { ok: true }
      },
      now: () => new Date(Date.UTC(2026, 9, 24)),
      appVersion: () => '0.0.0-test',
      ...over
    }
    return { deps, requests }
  }
  const skippedOf = (request: ExportDirectoryRequest) =>
    (
      JSON.parse(request.entries.find((e) => e.name === 'manifest.json')!.bytes.toString('utf8')) as {
        skipped: unknown[]
      }
    ).skipped

  it('lists a store the export could not read as skipped with a closed reason', async () => {
    const { deps, requests } = build({
      extraSkips: async () => [{ store: 'participant-notes', reason: 'unreachable' }]
    })
    expect(await createDataExport(deps)()).toEqual({ ok: true, records: 0, skipped: 1 })
    expect(skippedOf(requests[0]!)).toEqual([{ store: 'participant-notes', reason: 'unreachable' }])
  })

  it('PR633 review: each export carries its own omissions, so overlapping exports cannot swap them', async () => {
    const gates: Array<(v: { records: []; skipped: { store: 'participant-notes'; reason: 'unreachable' }[] }) => void> =
      []
    const { deps, requests } = build({
      extraRecords: () => new Promise((resolve) => gates.push(resolve))
    })
    const run = createDataExport(deps)
    const failed = run()
    const succeeded = run()
    await vi.waitFor(() => expect(gates).toHaveLength(2))
    // the failed export's Operator read finishes first, the successful one finishes last
    gates[0]!({
      records: [],
      skipped: [{ store: 'participant-notes', reason: 'unreachable' }]
    })
    gates[1]!({ records: [], skipped: [] })
    expect(await failed).toEqual({ ok: true, records: 0, skipped: 1 })
    expect(await succeeded).toEqual({ ok: true, records: 0, skipped: 0 })
    expect(skippedOf(requests[0]!)).toEqual([{ store: 'participant-notes', reason: 'unreachable' }])
    expect(skippedOf(requests[1]!)).toEqual([])
  })

  it('PR633 review: the production host keeps no shared omission flag', () => {
    const src = readFileSync(join(__dirname, 'data-rights-host.ts'), 'utf8')
    expect(src).not.toMatch(/let\s+operatorOmitted/)
    expect(src).not.toMatch(/extraSkips\s*:/)
  })

  it('without omissions the manifest is unchanged', async () => {
    const { deps, requests } = build()
    expect(await createDataExport(deps)()).toEqual({ ok: true, records: 0, skipped: 0 })
    expect(skippedOf(requests[0]!)).toEqual([])
  })
})
