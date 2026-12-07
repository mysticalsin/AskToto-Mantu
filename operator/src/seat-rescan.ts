import { isApprovedSeat, isRealSeat, issuedLicenseActive, parseLicenseId } from './fleet'
import type { IssuedLicenseRow, OperatorStore, SeatRow } from './store'

const DAY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_STALE_SEAT_DAYS = 30

export type SeatRescanMode = 'rescan' | 'reset'

export interface SeatRescanOptions {
  mode?: SeatRescanMode
  staleDays?: number
}

export interface SeatRescanSummary {
  mode: SeatRescanMode
  scanned: number
  valid: number
  removed: number
  reconciled: number
  removedIds: string[]
  validIds: string[]
}

function normalizedHostKey(seat: Pick<SeatRow, 'hostname' | 'os'>): string | null {
  const host = (seat.hostname || '').trim().toLowerCase()
  const os = (seat.os || '').trim().toLowerCase()
  if (!host || !os || os === 'unknown') return null
  return `${os}::${host}`
}

function findActiveLicenseForSeat(
  seat: Pick<SeatRow, 'device_id' | 'license_jti'>,
  issuedByJti: Map<string, IssuedLicenseRow>,
  activeByDevice: Map<string, IssuedLicenseRow>,
  now: number
): IssuedLicenseRow | null {
  const jti = parseLicenseId(seat.license_jti)
  if (jti) {
    const direct = issuedByJti.get(jti)
    if (direct && issuedLicenseActive(direct, now)) return direct
  }
  const bound = activeByDevice.get(seat.device_id)
  if (bound && issuedLicenseActive(bound, now)) return bound
  return null
}

/**
 * Reset or rescan fleet seats in D1/OperatorStore.
 * - `mode: 'reset'`: clears all seat records so only actively heartbeating Métis installs re-register
 *   cleanly as valid seats on their next heartbeat (issued licenses remain untouched).
 * - `mode: 'rescan'`: removes synthetic/non-real rows, stale unlicensed seats older than `staleDays`,
 *   and older duplicate hostname+OS ghost rows, then reconciles valid seats against `issued_licenses`.
 */
export async function rescanFleetSeats(
  store: Pick<OperatorStore, 'listSeats' | 'listIssuedLicenses' | 'deleteSeat' | 'upsertSeat'>,
  now: number,
  opts: SeatRescanOptions = {}
): Promise<SeatRescanSummary> {
  const mode: SeatRescanMode = opts.mode === 'reset' ? 'reset' : 'rescan'
  const staleDays = Number.isFinite(opts.staleDays) && (opts.staleDays ?? 0) > 0 ? Math.min(365, Math.floor(opts.staleDays!)) : DEFAULT_STALE_SEAT_DAYS
  const staleCutoff = now - staleDays * DAY_MS

  const [seats, issued] = await Promise.all([store.listSeats(), store.listIssuedLicenses()])
  const scanned = seats.length

  if (mode === 'reset') {
    const removedIds: string[] = []
    for (const seat of seats) {
      if (store.deleteSeat && (await store.deleteSeat(seat.device_id))) {
        removedIds.push(seat.device_id)
      }
    }
    return {
      mode: 'reset',
      scanned,
      valid: seats.length - removedIds.length,
      removed: removedIds.length,
      reconciled: 0,
      removedIds,
      validIds: seats.filter((s) => !removedIds.includes(s.device_id)).map((s) => s.device_id)
    }
  }

  const issuedByJti = new Map(issued.map((row) => [row.jti, row]))
  const activeByDevice = new Map<string, IssuedLicenseRow>()
  for (const row of issued) {
    if (!row.activated_device || !issuedLicenseActive(row, now)) continue
    const prev = activeByDevice.get(row.activated_device)
    if (!prev || row.exp > prev.exp) activeByDevice.set(row.activated_device, row)
  }

  const dropIds = new Set<string>()

  // Pass 1: drop non-real/synthetic rows and stale seats without an active issued license.
  const survivors: SeatRow[] = []
  for (const seat of seats) {
    if (!isRealSeat(seat)) {
      dropIds.add(seat.device_id)
      continue
    }
    const activeLic = findActiveLicenseForSeat(seat, issuedByJti, activeByDevice, now)
    const isFresh = seat.last_seen >= staleCutoff
    if (!isFresh && !activeLic) {
      dropIds.add(seat.device_id)
      continue
    }
    survivors.push(seat)
  }

  // Pass 2: deduplicate older unlicensed ghost profiles on the same hostname + OS.
  const byHost = new Map<string, SeatRow[]>()
  for (const seat of survivors) {
    const key = normalizedHostKey(seat)
    if (!key) continue
    const list = byHost.get(key) ?? []
    list.push(seat)
    byHost.set(key, list)
  }
  for (const list of byHost.values()) {
    if (list.length <= 1) continue
    list.sort((a, b) => {
      const aLic = findActiveLicenseForSeat(a, issuedByJti, activeByDevice, now) ? 1 : 0
      const bLic = findActiveLicenseForSeat(b, issuedByJti, activeByDevice, now) ? 1 : 0
      if (aLic !== bLic) return bLic - aLic
      const aVerified = a.sso_verified_email ? 1 : 0
      const bVerified = b.sso_verified_email ? 1 : 0
      if (aVerified !== bVerified) return bVerified - aVerified
      return b.last_seen - a.last_seen
    })
    for (let i = 1; i < list.length; i++) {
      const dup = list[i]
      // Never drop a duplicate that holds its own distinct active issued license or verified email.
      const dupLic = findActiveLicenseForSeat(dup, issuedByJti, activeByDevice, now)
      if (!dupLic && !dup.sso_verified_email) {
        dropIds.add(dup.device_id)
      }
    }
  }

  const removedIds: string[] = []
  for (const id of dropIds) {
    if (store.deleteSeat && (await store.deleteSeat(id))) {
      removedIds.push(id)
    }
  }

  // Pass 3: reconcile remaining valid seats' license labels and bindings against issued_licenses.
  const validSeats = survivors.filter((s) => !dropIds.has(s.device_id))
  let reconciled = 0
  for (const seat of validSeats) {
    const activeLic = findActiveLicenseForSeat(seat, issuedByJti, activeByDevice, now)
    let nextJti = seat.license_jti ?? null
    let nextLicense = seat.license ?? null
    let nextApproval = seat.approval ?? (isApprovedSeat(seat) ? 'approved' : 'pending')

    if (activeLic) {
      const expectedLabel = activeLic.last4 ? `licensed · ${activeLic.last4}` : 'licensed'
      nextJti = activeLic.jti
      nextLicense = expectedLabel
    } else if (seat.license_jti) {
      const bound = issuedByJti.get(seat.license_jti)
      if (bound && (bound.revoked || bound.exp * 1000 <= now)) {
        nextJti = null
        nextLicense = bound.revoked ? 'revoked' : 'expired'
      }
    }

    if (
      nextJti !== (seat.license_jti ?? null) ||
      nextLicense !== (seat.license ?? null) ||
      nextApproval !== (seat.approval ?? null)
    ) {
      await store.upsertSeat({
        ...seat,
        license_jti: nextJti,
        license: nextLicense,
        approval: nextApproval
      })
      reconciled += 1
    }
  }

  return {
    mode: 'rescan',
    scanned,
    valid: validSeats.length,
    removed: removedIds.length,
    reconciled,
    removedIds,
    validIds: validSeats.map((s) => s.device_id)
  }
}
