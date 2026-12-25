/**
 * License client kept for the frozen onboarding scene and the compiled-off boot gate. It speaks a
 * fixed JSON contract. The self-hosted server tree and the 12h phone-home timer are removed.
 *
 * MQA-068 — enforcement is COMPILED OFF in the shipped app, and no setting turns it on. App.tsx's
 * LICENSE_ENFORCEMENT stops the gate from being consulted. The Settings license section is removed.
 * Nothing here phones home on a timer. A machine-wide managed-config that sets licenseGateEnabled
 * does not start a heartbeat. Do not restore that phrasing without a new activation form and a
 * re-verified gate. The frozen onboarding scene can still call licenseActivate when its own flag is on.
 *
 * MQA-281/282 (Act 5, License/trial) added three things, all still behind the compiled-off gate:
 *   1. `verifyLease` — Ed25519 verification of a signed offline lease, delegated to the pure,
 *      Electron-free `license-lease-verify.ts`. `checkLicenseGrace()` prefers a valid lease over the
 *      wall-clock grace below whenever one is present.
 *   2. `noteQualifyingUse` / the local trial fallback (`license-trial.ts`) — someone who never gets a
 *      license key still gets a bounded trial window. The clock starts on the first real suggestion
 *      or summary Métis delivers, never on install or first launch.
 *   3. `fetchLicenseConfig` — reads `GET /license/config` for the frozen onboarding ActLicense scene.
 *      Informational only.
 * No price and no checkout in this file. Operator licences stay. A device with no key uses the local
 * trial above.
 */
import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { isDemoTagged } from '@shared/demo-guard'
import { getSettings, setSettings } from './store'
import type { AskMode, LicenseActivateReply, LicenseActivateResult, LicenseConfigResult } from '@shared/ipc'
import { getLicenseLeasePublicKeyRaw } from './license-lease-key'
import { isLeaseValidNow, verifyLeaseToken, type LeasePayload } from './license-lease-verify'
import { shouldStartTrial, trialStatus } from './license-trial'
import { isSecureLicenseServerUrl, normalizeLicenseServerUrl } from './license/server-url'

const ACTIVATE_TIMEOUT_MS = 10_000
const CONFIG_FETCH_TIMEOUT_MS = 8_000
// Soft grace: while licenseValid and inside this window, a launch never touches the network at all.
const GRACE_MS = 7 * 24 * 60 * 60 * 1000
// Hard cap: even with zero connectivity, a license keeps working for this long past its last successful
// validation before the app blocks — an offline user gets a month of runway, not an indefinite bypass.
const HARD_CAP_MS = 30 * 24 * 60 * 60 * 1000

function machineIdPath(): string {
  return join(app.getPath('userData'), 'machine-id.txt')
}

let cachedMachineId: { path: string; id: string; durable: boolean } | null = null

const readText = (path: string): string => readFileSync(path, 'utf8')
const writeExclusive = (path: string, text: string): void => writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
const linkExclusive = (src: string, dst: string): void => linkSync(src, dst)
const renameAtomic = (src: string, dst: string): void => renameSync(src, dst)
const statMtime = (path: string): number => statSync(path).mtimeMs
const unlinkFile = (path: string, force = false): void => rmSync(path, { force })

function readMachineId(path: string): string | null {
  try {
    return readText(path).trim() || null
  } catch {
    return null
  }
}

const STALE_REPAIR_LOCK_MS = 5_000
/** Legacy empty `.recover` files from older versions have no owner record; treat one this old as abandoned. */
const ABANDONED_GATE_MS = 60_000
/** Upper bound on sequential crashed reclaimers for the same stale lock before failing closed. */
const MAX_RECLAIM_ATTEMPTS = 16

function ownerIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // EPERM and every unexpected failure are unknown, not proof that a process died.
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

function parseOwnerRecord(raw: string): { pid: number; createdAt: number } | null {
  try {
    const owner: unknown = JSON.parse(raw)
    if (!owner || typeof owner !== 'object') return null
    const { pid, createdAt } = owner as { pid?: unknown; createdAt?: unknown }
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
    return { pid, createdAt }
  } catch {
    return null
  }
}

function isStaleDeadOwner(raw: string): boolean {
  const owner = parseOwnerRecord(raw)
  if (!owner) return false
  return Date.now() - owner.createdAt >= STALE_REPAIR_LOCK_MS && ownerIsGone(owner.pid)
}

function makeOwnerRecord(): string {
  return JSON.stringify({ pid: process.pid, createdAt: Date.now(), nonce: randomUUID() })
}

/** Publishes `body` atomically at `target` via temp file + hard-link, with EEXIST on contention. */
function publishExclusive(target: string, body: string): 'acquired' | 'exists' | 'error' {
  const staged = `${target}.${randomUUID()}.tmp`
  try {
    writeExclusive(staged, body)
    linkExclusive(staged, target)
    return 'acquired'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'exists' : 'error'
  } finally {
    try {
      unlinkFile(staged, true)
    } catch {
      /* best effort */
    }
  }
}

function unlinkOwned(path: string, expectedBody: string): void {
  try {
    if (readText(path) === expectedBody) unlinkFile(path)
  } catch {
    /* fail closed if ownership changed or file is already gone */
  }
}

/**
 * Checks a legacy `${lockPath}.recover` gate if present:
 *  - absent: unblocked
 *  - live owner, fresh empty legacy file, or unreadable/corrupt non-empty file: fail closed
 *  - confirmed dead owner (ESRCH + aged) or abandoned empty legacy file (>= ABANDONED_GATE_MS): unblocked
 */
function inspectLegacyRecoveryGate(legacyPath: string): { blocked: boolean; removableRaw: string | null } {
  let raw: string
  try {
    raw = readText(legacyPath)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { blocked: false, removableRaw: null }
      : { blocked: true, removableRaw: null }
  }
  if (raw === '') {
    try {
      if (Date.now() - statMtime(legacyPath) < ABANDONED_GATE_MS) {
        return { blocked: true, removableRaw: null }
      }
      return { blocked: false, removableRaw: '' }
    } catch {
      return { blocked: true, removableRaw: null }
    }
  }
  return isStaleDeadOwner(raw) ? { blocked: false, removableRaw: raw } : { blocked: true, removableRaw: null }
}

function acquireReclaimSlot(
  lockPath: string,
  targetHash: string
): { slotPath: string; slotBody: string; priorDeadSlots: Array<{ path: string; raw: string }> } | null {
  const priorDeadSlots: Array<{ path: string; raw: string }> = []
  for (let attempt = 0; attempt < MAX_RECLAIM_ATTEMPTS; attempt++) {
    const slotPath = `${lockPath}.reclaim-${targetHash}.${attempt}`
    const slotBody = makeOwnerRecord()
    const outcome = publishExclusive(slotPath, slotBody)
    if (outcome === 'acquired') return { slotPath, slotBody, priorDeadSlots }
    if (outcome !== 'exists') return null
    let existingRaw: string
    try {
      existingRaw = readText(slotPath)
    } catch {
      return null
    }
    if (!isStaleDeadOwner(existingRaw)) return null
    priorDeadSlots.push({ path: slotPath, raw: existingRaw })
  }
  return null
}

/**
 * MQA-344: Race-safe stale lock reclamation bound to the exact stale lock bytes.
 *
 * Each reclaim publishes a PID+nonce owner record into `${lockPath}.reclaim-<sha256(raw)>.<attempt>` via
 * atomic `linkSync`. A live survivor in slot `k` blocks every other process; if slot `k`'s owner is
 * confirmed dead (ESRCH + aged), survivors race atomically for slot `k + 1` while prior slots remain on
 * disk until the stale lock itself is removed.
 */
function reclaimStaleRepairLock(lockPath: string): boolean {
  let raw: string
  try {
    raw = readText(lockPath)
  } catch {
    return false
  }
  if (!isStaleDeadOwner(raw)) return false

  const legacyPath = `${lockPath}.recover`
  const legacy = inspectLegacyRecoveryGate(legacyPath)
  if (legacy.blocked) return false

  const targetHash = createHash('sha256').update(raw).digest('hex').slice(0, 16)
  const claim = acquireReclaimSlot(lockPath, targetHash)
  if (!claim) return false

  let removedLock = false
  try {
    if (readText(lockPath) !== raw || !isStaleDeadOwner(raw)) return false
    unlinkFile(lockPath)
    removedLock = true
    return true
  } catch {
    return false
  } finally {
    if (removedLock) {
      for (const dead of claim.priorDeadSlots) unlinkOwned(dead.path, dead.raw)
      if (legacy.removableRaw !== null) unlinkOwned(legacyPath, legacy.removableRaw)
    }
    unlinkOwned(claim.slotPath, claim.slotBody)
  }
}

function acquireRepairLock(lockPath: string): (() => void) | null {
  const owner = makeOwnerRecord()
  const first = publishExclusive(lockPath, owner)
  if (first === 'error') return null
  if (first === 'exists') {
    if (!reclaimStaleRepairLock(lockPath)) return null
    if (publishExclusive(lockPath, owner) !== 'acquired') return null
  }
  return () => unlinkOwned(lockPath, owner)
}

function repairEmptyMachineId(path: string, id: string): void {
  const release = acquireRepairLock(`${path}.lock`)
  if (!release) return
  const tempPath = `${path}.${randomUUID()}.tmp`
  try {
    if (readText(path).trim()) return
    writeExclusive(tempPath, id)
    // A concurrent writer that established a valid ID wins; rename is atomic for other readers.
    if (!readText(path).trim()) renameAtomic(tempPath, path)
  } catch {
    // A missing/unwritable file is not durable. Retry on the next call without using this ID online.
  } finally {
    try {
      unlinkFile(tempPath, true)
    } catch {
      /* best effort */
    }
    release()
  }
}

function machineIdentity(): { id: string; durable: boolean } {
  const path = machineIdPath()
  const existing = readMachineId(path)
  if (existing) {
    cachedMachineId = { path, id: existing, durable: true }
    return cachedMachineId
  }

  // A failed first write must not create another seat on the next heartbeat. Keep the same ID in
  // memory, and retry persisting it if the data folder becomes writable later in this process.
  const id = cachedMachineId?.path === path ? cachedMachineId.id : randomUUID()
  try {
    writeExclusive(path, id)
  } catch (error) {
    // Another process may have created the file. Its persisted identity wins over our temporary one;
    // a zero-byte file can be repaired only while holding a cross-process exclusive lock.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && !readMachineId(path)) repairEmptyMachineId(path, id)
  }
  const persisted = readMachineId(path)
  cachedMachineId = { path, id: persisted || id, durable: Boolean(persisted) }
  return cachedMachineId
}

/** Stable per-install id, generated once and persisted to disk. Deliberately NOT derived from hostname
 *  or OS username — both can change (a renamed machine, a different login) and would make a real device
 *  look like a brand-new activation to the license server, silently burning a seat every time. */
export function getMachineId(): string {
  return machineIdentity().id
}

/** A licence must bind only to an identity that survives an app restart. */
export function getDurableMachineId(): string | null {
  const identity = machineIdentity()
  return identity.durable ? identity.id : null
}

const ServerOkSchema = z.object({
  ok: z.literal(true),
  companyName: z.string(),
  seatCap: z.number(),
  seatsUsed: z.number(),
  expiresAt: z.number().nullable(),
  // Additive-only: absent when the server never issued a lease, so an older response still parses.
  lease: z.string().optional()
})
const ServerErrSchema = z.object({
  ok: z.literal(false),
  error: z.enum(['invalid', 'revoked', 'expired', 'seat_limit_reached', 'not_activated'])
})
const ServerResponseSchema = z.union([ServerOkSchema, ServerErrSchema])

/** POST to the license server and normalize every failure mode (unreachable, timeout, non-JSON, a shape
 *  that doesn't match the contract) into the same { ok:false, error:'network' } the callers below treat
 *  identically to "couldn't verify right now" — never as a revoke. */
async function postJson(url: string, body: unknown): Promise<LicenseActivateResult> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(ACTIVATE_TIMEOUT_MS)
    })
  } catch {
    return { ok: false, error: 'network' }
  }
  try {
    const parsed = ServerResponseSchema.safeParse(await res.json())
    if (!parsed.success) return { ok: false, error: 'network' }
    if (!parsed.data.ok) return { ok: false, error: parsed.data.error }
    return {
      ok: true,
      companyName: parsed.data.companyName,
      seatCap: parsed.data.seatCap,
      expiresAt: parsed.data.expiresAt,
      lease: parsed.data.lease
    }
  } catch {
    return { ok: false, error: 'network' }
  }
}

/** Activate this machine against `serverUrl`. On success, persists the activation to settings. On any
 *  failure (rejected by the server, or unreachable) settings are left completely untouched — a failed
 *  re-activation attempt (typo'd key, server hiccup) must never un-license a device that already works. */
export async function activateLicense(serverUrl: string, licenseKey: string): Promise<LicenseActivateResult> {
  const url = normalizeServerUrl(serverUrl)
  if (!isSecureLicenseServerUrl(url)) return { ok: false, error: 'insecure_url' }
  const machineId = getDurableMachineId()
  if (!machineId) return { ok: false, error: 'device_identity_unavailable' }
  const r = await postJson(`${url}/activate`, {
    licenseKey: licenseKey.trim(),
    machineId,
    machineName: hostname()
  })
  if (r.ok) {
    setSettings({
      licenseServerUrl: url,
      licenseKey: licenseKey.trim(),
      licenseCompanyName: r.companyName ?? '',
      licenseSeatCap: r.seatCap ?? 0,
      licenseExpiresAt: r.expiresAt ?? null,
      licenseValid: true,
      licenseLastValidatedAt: Date.now(),
      // Only overwritten when THIS response carried one (additive-only server contract — see
      // ServerOkSchema above). A server that has leases configured always includes a fresh one on
      // every successful activate/heartbeat, so an absent field here means "this deployment doesn't
      // sign leases", not "the lease was revoked" — leave whatever was persisted before untouched.
      ...(r.lease !== undefined ? { licenseLease: r.lease } : {})
    })
  }
  return r
}

/** `activateLicense` for the renderer-facing IPC reply: the signed lease holds the licence key, so it never leaves main. */
export async function activateLicenseForRenderer(serverUrl: string, licenseKey: string): Promise<LicenseActivateReply> {
  const { lease: _lease, ...reply } = await activateLicense(serverUrl, licenseKey)
  return reply
}

/** Bare remote servers use HTTPS; only loopback development servers default to HTTP. */
export function normalizeServerUrl(raw: string): string {
  return normalizeLicenseServerUrl(raw)
}

/** Re-validate the already-saved activation. Called by checkLicenseGrace() in the background once the
 *  7-day soft grace has passed, never awaited by it (a launch must never block on this network call). */
export async function heartbeat(): Promise<LicenseActivateResult> {
  const s = getSettings()
  if (!s.licenseServerUrl || !s.licenseKey) return { ok: false, error: 'not_activated' }
  const url = normalizeServerUrl(s.licenseServerUrl)
  if (!isSecureLicenseServerUrl(url)) return { ok: false, error: 'insecure_url' }
  const machineId = getDurableMachineId()
  if (!machineId) return { ok: false, error: 'network' }
  const r = await postJson(`${url}/heartbeat`, {
    licenseKey: s.licenseKey,
    machineId
  })
  if (r.ok) {
    setSettings({
      licenseCompanyName: r.companyName ?? s.licenseCompanyName,
      licenseSeatCap: r.seatCap ?? s.licenseSeatCap,
      licenseExpiresAt: r.expiresAt ?? s.licenseExpiresAt,
      licenseValid: true,
      licenseLastValidatedAt: Date.now(),
      ...(r.lease !== undefined ? { licenseLease: r.lease } : {})
    })
  } else if (r.error === 'revoked' || r.error === 'expired' || r.error === 'not_activated' || r.error === 'invalid') {
    // Any explicit verdict from the server ABOUT THIS MACHINE un-licenses the device: revoked/expired
    // (license-wide), not_activated (an admin freed this seat in the dashboard), or invalid (the license
    // was deleted). Only genuine connectivity noise — 'network', timeout, malformed response — leaves
    // licenseValid untouched, so a flaky connection alone can't brick a working install.
    // The signed lease outranks licenseValid in checkLicenseGrace, so it goes too: a revoked or freed seat
    // must not keep working for the rest of the lease's 14 days (D7-1).
    setSettings({ licenseValid: false, licenseLease: '' })
  }
  return r
}

export interface LicenseGraceResult {
  allowed: boolean
  reason?: 'not_activated' | 'expired_grace' | 'trial_expired'
  /** Present, and the sole reason `allowed` is true, when a verified signed lease (not the wall-clock
   *  grace below, not the local trial) is what let this device through — Settings/LicenseGate's
   *  "Continue on your offline lease (expires …)" copy reads this. */
  leaseExpiresAt?: number
  /** Present whenever the local trial fallback (never a server key) is what let this device through. */
  trialActive?: boolean
  /** Days left on the trial — 0 whenever trialActive is not true (never started, expired, or
   *  superseded by a real activation/lease). */
  trialDaysRemaining?: number
}

/** Verify a compact offline lease token against this build's bundled Ed25519 public key
 *  (license-lease-key.ts). Pure delegation to license-lease-verify.ts's verifyLeaseToken — kept as its
 *  own named export here because it's the one call site every caller in this app should use (always
 *  the bundled key, never a caller-supplied one), matching the task's "license.ts adds verifyLease()"
 *  shape. Returns null on ANY failure (empty/missing token, wrong key, tampered payload or signature,
 *  malformed shape) — never throws. */
export function verifyLease(lease: string | null | undefined): LeasePayload | null {
  if (!lease) return null
  const publicKey = getLicenseLeasePublicKeyRaw()
  if (!publicKey) return null
  return verifyLeaseToken(lease, publicKey)
}

/** The settings' lease, only when it verifies AND was issued for this licence key on this device. A lease
 *  copied from another install, or issued for a key that is no longer the saved one, grants nothing (D7-1). */
function leaseForThisInstall(s: { licenseLease: string; licenseKey: string }): LeasePayload | null {
  const lease = verifyLease(s.licenseLease)
  if (!lease || lease.licenseKey !== s.licenseKey.trim()) return null
  return lease.machineId === getDurableMachineId() ? lease : null
}

/** Called by the license:gate IPC handler (main/index.ts), which backs the renderer's boot gate
 *  (App.tsx's <LicenseGate/>). Offline-first: a valid, recently-checked license never touches the network.
 *
 * Priority order (MQA-282): a valid SIGNED LEASE outranks everything else below it — it is a strictly
 * stronger, tamper-resistant proof (the server's private key signed a specific notAfter; rolling the
 * local clock backwards cannot extend it, unlike the wall-clock grace this sits above). Only when there
 * is no valid lease does this fall back to: the existing wall-clock activation grace (unchanged
 * behavior for every install that predates Act 5), and finally — for a device that has NEVER activated
 * anything — the local trial fallback (license-trial.ts), which starts on first qualifying use, not
 * here and not on install (see noteQualifyingUse below). */
export function checkLicenseGrace(): LicenseGraceResult {
  const s = getSettings()
  if (!s.licenseGateEnabled) return { allowed: true }

  const lease = leaseForThisInstall(s)
  if (isLeaseValidNow(lease)) {
    return { allowed: true, leaseExpiresAt: (lease as LeasePayload).notAfter }
  }

  if (!s.licenseValid) {
    const trial = trialStatus(s.trialStartedAt)
    if (trial.state === 'active') {
      return { allowed: true, trialActive: true, trialDaysRemaining: trial.daysRemaining }
    }
    if (trial.state === 'expired') {
      return { allowed: false, reason: 'trial_expired', trialDaysRemaining: 0 }
    }
    return { allowed: false, reason: 'not_activated' }
  }

  const age = Date.now() - s.licenseLastValidatedAt

  // A negative age means the last validation is stamped in the FUTURE. The system clock was set
  // backwards, or the stored timestamp is corrupt. Local time cannot bound the offline grace, so
  // this refuses it and asks the saved server once. An online machine self-heals on that call
  // (heartbeat restamps lastValidatedAt). An offline clock change stays blocked. No interval in
  // index.ts repeats this.
  if (age < 0) {
    void heartbeat()
    return { allowed: false, reason: 'expired_grace' }
  }
  if (age < GRACE_MS) return { allowed: true } // soft grace — no network call, so launch never waits on connectivity

  if (age < HARD_CAP_MS) {
    void heartbeat() // background re-check only; the launch itself never waits on it
    return { allowed: true }
  }

  return { allowed: false, reason: 'expired_grace' }
}

/**
 * The Act-5 trial hook. Call this from the ONE seam that delivers a real result to the user — the
 * successful completion of a real ask (main/index.ts's streamDone sends, gated on `gotToken`) — never
 * from anywhere near app startup/install. Idempotent and cheap: once `trialStartedAt` is set it can
 * never be pushed forward, and this is a complete no-op for the overwhelming common case (licensing
 * off, or a device that already activated/started its trial) — a single settings read, no network call.
 *
 * `taggedFields` is the belt-and-suspenders half of the MQA-278 demo guard: Act 2's onboarding demo is
 * structurally incapable of reaching this call at all (it never touches window.toto / the ask pipeline —
 * see onboarding-demo.ts's own IPC-free contract test), but callers pass the ask's own prompt/transcript
 * through anyway so a demo-tagged payload (@shared/demo-guard's reserved prefix) is refused even if some
 * future wiring mistake ever let a demo-originated call reach here. */
export function noteQualifyingUse(mode: AskMode | string, ...taggedFields: Array<string | null | undefined>): void {
  if (isDemoTagged(...taggedFields)) return
  const s = getSettings()
  if (!shouldStartTrial({ trialStartedAt: s.trialStartedAt, mode })) return
  setSettings({ trialStartedAt: Date.now() })
}

/** Live status for the compiled-off LicenseGate. The Settings license section is removed.
 *  independent of whether the gate is currently enforcing anything, so a device can see "you're covered
 *  by a lease until …" or "N days left in your trial" even while `licenseGateEnabled` is off. Trial
 *  status is deliberately reported as inactive once a real activation exists (`licenseValid`) — the
 *  trial is a fallback for someone with no key, not a second clock running alongside a real one. */
export interface LicenseDisplayStatus {
  leaseExpiresAt: number | null
  trialActive: boolean
  trialDaysRemaining: number
}
export function licenseDisplayStatus(): LicenseDisplayStatus {
  const s = getSettings()
  const lease = leaseForThisInstall(s)
  const leaseExpiresAt = isLeaseValidNow(lease) ? (lease as LeasePayload).notAfter : null
  const trial = s.licenseValid ? { state: 'none' as const, daysRemaining: 0 } : trialStatus(s.trialStartedAt)
  return {
    leaseExpiresAt,
    trialActive: trial.state === 'active',
    trialDaysRemaining: trial.daysRemaining
  }
}

const LicenseConfigResponseSchema = z.object({
  ok: z.literal(true),
  licenseEnforcement: z.boolean(),
  licenseUiEnabled: z.boolean(),
  drift: z.boolean()
})

/** Reads `GET /license/config`. Informational only, never itself a gate. The frozen onboarding
 *  ActLicense scene is the caller. Unauthenticated, so no license key is required, only a server URL. */
export async function fetchLicenseConfig(serverUrl: string): Promise<LicenseConfigResult> {
  const url = normalizeServerUrl(serverUrl)
  if (!isSecureLicenseServerUrl(url)) return { ok: false, error: 'insecure_url' }
  try {
    const res = await fetch(`${url}/license/config`, {
      redirect: 'error',
      signal: AbortSignal.timeout(CONFIG_FETCH_TIMEOUT_MS)
    })
    const parsed = LicenseConfigResponseSchema.safeParse(await res.json())
    if (!parsed.success) return { ok: false, error: 'network' }
    return {
      ok: true,
      licenseEnforcement: parsed.data.licenseEnforcement,
      licenseUiEnabled: parsed.data.licenseUiEnabled,
      drift: parsed.data.drift
    }
  } catch {
    return { ok: false, error: 'network' }
  }
}

// Member-pass foundation (Phase 5). Extends this module; does not replace phone-home above.
// LICENSE_ACTIVATION_OPEN=false — Activate is honest ActivationUnavailable. See
// src/main/license/activate.ts and docs/design/IDENTITY-CARD.md.
export {
  activate as activateMemberLicense,
  deactivate as deactivateMemberLicense,
  status as memberLicenseStatus,
  verifyCached as verifyCachedMemberLicense,
  identitySnapshot,
  importLicenseMetis,
  maybeRegisterInstall
} from './license/activate'
export { hashDeviceId, formatSerialDisplay, resolveDeviceIdentity } from './license/device'
export { verifyLicenseJws, signLicenseJws } from './license/jws'
export { LICENSE_ACTIVATION_OPEN } from '@shared/license-types'
