/**
 * Phone-home license activation against a self-hosted license server (server side lives in
 * license-server/, built separately — this file only ever speaks its fixed JSON contract).
 *
 * MQA-068 — enforcement is COMPILED OFF in the shipped app, and no setting turns it on. The wiring is
 * all present (main/index.ts's license:gate IPC handler calls checkLicenseGrace() for the renderer's
 * boot gate, and a 12h interval re-validates via heartbeat() whenever licenseGateEnabled &&
 * licenseValid) but two renderer constants sit above it: App.tsx's LICENSE_ENFORCEMENT, which stops the
 * gate ever being consulted, and Settings.tsx's LICENSE_UI_ENABLED, which hides the only activation
 * form in the app. So licenseValid can never become true, so the heartbeat can never run, so nothing
 * here executes on a shipped build no matter what licenseGateEnabled says — including a machine-wide
 * managed-config that sets and locks it. This header used to claim the subsystem was live whenever that
 * setting was on, which is the drift the ledger row is about: do not restore that phrasing without
 * flipping BOTH constants and re-verifying activation end to end.
 *
 * MQA-281/282 (Act 5 — License/trial) added three things, all still behind the same off-by-default
 * switches above:
 *   1. `verifyLease` — Ed25519 verification of the server's signed offline "lease" (license-server's
 *      lib/lease.mjs), delegated to the pure, Electron-free `license-lease-verify.ts` so it's trivially
 *      testable and tamper-proof. `checkLicenseGrace()` now prefers a valid lease over the wall-clock
 *      grace below whenever one is present — a stronger, tamper-resistant proof, never a weaker one.
 *   2. `noteQualifyingUse` / the local trial fallback (`license-trial.ts`) — someone who never gets (or
 *      never wants) a real license key still gets a bounded, HONEST trial window, but the clock starts
 *      on the first REAL suggestion/summary Métis actually delivers, never on install or first launch.
 *   3. `fetchLicenseConfig` — reads the server's `GET /license/config` declaration (license-server's
 *      lib/license-gate.mjs) for the onboarding ActLicense scene to show, informational only.
 * No price, no checkout, anywhere in this file: keys are minted and handed out by an operator, or a
 * device runs on the local trial above. See license-server/README.md's "no purchase, no price" note.
 */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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

function readMachineId(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').trim() || null
  } catch {
    return null
  }
}

const STALE_REPAIR_LOCK_MS = 5_000

function ownerIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // EPERM and every unexpected failure are unknown, not proof that a process died.
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

function reclaimStaleRepairLock(lockPath: string): boolean {
  // A separate exclusive recovery gate prevents two survivors from removing the same stale owner and
  // then accidentally removing one another's new lock. An unidentifiable/active owner stays locked.
  const recoveryPath = `${lockPath}.recover`
  let recovery: number
  try {
    recovery = openSync(recoveryPath, 'wx', 0o600)
  } catch {
    return false
  }
  try {
    const raw = readFileSync(lockPath, 'utf8')
    const owner: unknown = JSON.parse(raw)
    if (!owner || typeof owner !== 'object') return false
    const { pid, createdAt } = owner as { pid?: unknown; createdAt?: unknown }
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return false
    if (Date.now() - createdAt < STALE_REPAIR_LOCK_MS || !ownerIsGone(pid)) return false
    if (readFileSync(lockPath, 'utf8') !== raw || !ownerIsGone(pid)) return false
    rmSync(lockPath)
    return true
  } catch {
    return false
  } finally {
    try {
      closeSync(recovery)
    } catch {
      /* best effort */
    }
    try {
      rmSync(recoveryPath, { force: true })
    } catch {
      /* fail closed on a stale recovery gate */
    }
  }
}

function acquireRepairLock(lockPath: string): (() => void) | null {
  const owner = JSON.stringify({ pid: process.pid, createdAt: Date.now() })
  const staged = `${lockPath}.${randomUUID()}.tmp`
  try {
    writeFileSync(staged, owner, { mode: 0o600, flag: 'wx' })
    try {
      // Hard-link publishes the fully-written owner record atomically, with EEXIST on contention.
      linkSync(staged, lockPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !reclaimStaleRepairLock(lockPath)) return null
      linkSync(staged, lockPath)
    }
    return () => {
      try {
        if (readFileSync(lockPath, 'utf8') === owner) rmSync(lockPath)
      } catch {
        /* fail closed if ownership changed */
      }
    }
  } catch {
    return null
  } finally {
    try {
      rmSync(staged, { force: true })
    } catch {
      /* best effort */
    }
  }
}

function repairEmptyMachineId(path: string, id: string): void {
  const release = acquireRepairLock(`${path}.lock`)
  if (!release) return
  const tempPath = `${path}.${randomUUID()}.tmp`
  try {
    if (readFileSync(path, 'utf8').trim()) return
    writeFileSync(tempPath, id, { mode: 0o600, flag: 'wx' })
    // A concurrent writer that established a valid ID wins; rename is atomic for other readers.
    if (!readFileSync(path, 'utf8').trim()) renameSync(tempPath, path)
  } catch {
    // A missing/unwritable file is not durable. Retry on the next call without using this ID online.
  } finally {
    try {
      rmSync(tempPath, { force: true })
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
    writeFileSync(path, id, { mode: 0o600, flag: 'wx' })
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
  // Additive-only (license-server README's "Offline leases" contract): absent entirely on a server
  // that never set LICENSE_LEASE_PRIVATE_KEY, so an older/lease-unaware deployment is unaffected.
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
  const key = getLicenseLeasePublicKeyRaw()
  return key ? verifyLeaseToken(lease, key) : null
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

  // A negative age means the last validation is stamped in the FUTURE — the system clock was set
  // backwards (or the stored timestamp is corrupt). Local time can't be trusted to bound the offline
  // grace, so don't grant it: fire a background re-check and require a real server verdict. An online
  // machine self-heals on the next tick/retry (heartbeat restamps lastValidatedAt to a sane now); an
  // offline clock-manipulator is blocked instead of getting an indefinite bypass. (The separate 12h
  // heartbeat interval in index.ts is unaffected by clock skew and still catches revokes independently.)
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

/** Live status for display (Settings' LicenseSection, and the boot-gate LicenseGate.tsx's copy) —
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

/** Reads the server's declared intent (`GET /license/config`, license-server's lib/license-gate.mjs) —
 *  purely informational, never itself a gate (see that module's own header: "does not itself gate
 *  anything on this server"). Used by the ActLicense onboarding scene to show, e.g., "your organization
 *  has not turned on license enforcement yet" before the user bothers pasting a key. Unauthenticated on
 *  the server side, so no license key is needed to call this — only a server URL. */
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
