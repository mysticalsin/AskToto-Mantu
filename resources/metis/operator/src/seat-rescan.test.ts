import { describe, expect, it } from 'vitest'
import { memoryStore, type SeatRow } from './store'
import { rescanFleetSeats } from './seat-rescan'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

function makeSeat(overrides: Partial<SeatRow> & { device_id: string }): SeatRow {
  return {
    seat_hash: `hash-${overrides.device_id}`,
    os: 'darwin',
    app_version: '2.20.0',
    first_seen: NOW - 2 * DAY,
    last_seen: NOW - 60_000,
    country: 'CA',
    city: 'Montreal',
    lat: 45.5,
    lon: -73.5,
    last_index_at: null,
    hostname: 'MacBook-Pro.local',
    sso_email: null,
    license: null,
    approval: 'approved',
    license_jti: null,
    ...overrides
  }
}

describe('rescanFleetSeats', () => {
  it('removes synthetic, stale unlicensed, and duplicate ghost seats while reconciling active licenses', async () => {
    const store = memoryStore()
    await store.putIssuedLicense({
      jti: 'lic-active-1',
      last4: 'sW44',
      key_hash: 'kh-1',
      days: 365,
      iat: Math.floor((NOW - DAY) / 1000),
      exp: Math.floor((NOW + 300 * DAY) / 1000),
      revoked: 0,
      created_at: NOW - DAY,
      created_by: 'owner@mantu.com',
      activated_device: 'seat-valid-mac'
    })

    // Valid active-licensed Mac (even if stale label was "trial")
    await store.upsertSeat(
      makeSeat({
        device_id: 'seat-valid-mac',
        hostname: 'Totos-Mac.local',
        license: 'trial',
        license_jti: 'lic-active-1',
        last_seen: NOW - 45 * DAY
      })
    )
    // Duplicate ghost on same Totos-Mac.local with no license
    await store.upsertSeat(
      makeSeat({
        device_id: 'seat-dup-mac',
        hostname: 'Totos-Mac.local',
        license: 'unlicensed',
        last_seen: NOW - 2 * DAY
      })
    )
    // Stale Windows machine from 80 days ago with no license
    await store.upsertSeat(
      makeSeat({
        device_id: 'seat-stale-win',
        os: 'win',
        hostname: 'DESKTOP-OLD',
        last_seen: NOW - 80 * DAY
      })
    )
    // Synthetic probe seat
    await store.upsertSeat(
      makeSeat({
        device_id: 'metis-prove-synthetic',
        hostname: 'prove',
        app_version: 'rf-prove'
      })
    )
    // Fresh valid seat on a different machine
    await store.upsertSeat(
      makeSeat({
        device_id: 'seat-fresh-win',
        os: 'win',
        hostname: 'MANTU-WIN-01',
        last_seen: NOW - 30_000
      })
    )

    const out = await rescanFleetSeats(store, NOW, { mode: 'rescan' })
    expect(out.mode).toBe('rescan')
    expect(out.scanned).toBe(5)
    expect(out.removed).toBe(3)
    expect(out.valid).toBe(2)
    expect(out.reconciled).toBe(1)
    expect(out.validIds.sort()).toEqual(['seat-fresh-win', 'seat-valid-mac'])
    expect(out.removedIds.sort()).toEqual(['metis-prove-synthetic', 'seat-dup-mac', 'seat-stale-win'])

    const reconciledSeat = await store.getSeat('seat-valid-mac')
    expect(reconciledSeat?.license).toBe('licensed · sW44')
    expect(reconciledSeat?.license_jti).toBe('lic-active-1')
  })

  it('reset mode clears all seats cleanly while keeping issued licenses intact', async () => {
    const store = memoryStore()
    await store.putIssuedLicense({
      jti: 'lic-keep-1',
      last4: 'K999',
      key_hash: 'kh-2',
      days: 30,
      iat: Math.floor((NOW - DAY) / 1000),
      exp: Math.floor((NOW + 29 * DAY) / 1000),
      revoked: 0,
      created_at: NOW - DAY,
      created_by: 'owner@mantu.com',
      activated_device: 'seat-1'
    })
    await store.upsertSeat(makeSeat({ device_id: 'seat-1' }))
    await store.upsertSeat(makeSeat({ device_id: 'seat-2', hostname: 'Other-Mac.local' }))

    const out = await rescanFleetSeats(store, NOW, { mode: 'reset' })
    expect(out.mode).toBe('reset')
    expect(out.scanned).toBe(2)
    expect(out.removed).toBe(2)
    expect(out.valid).toBe(0)
    expect(await store.listSeats()).toHaveLength(0)
    expect(await store.listIssuedLicenses()).toHaveLength(1)
  })
})
