import { app, shell, safeStorage } from 'electron'
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { forgetHeldWrite, heldBytes, saveKeepingNewest } from './infra/storage/held-writes'
import { join } from 'node:path'
import type { ICachePlugin, PublicClientApplication, TokenCacheContext } from '@azure/msal-node'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { setSettings } from './store'
import { auditSubjectId, redactedSignInDenial } from './auth-audit-id'
import { auditLog, mainLog, setAuditActor } from './logger'
import { usesMasterKeyBackend, encryptSecret, decryptSecret } from './secrets'
import { EMPTY_TOKEN_CACHE, tokenCacheHasEntries } from './auth-token-cache'
import { adminManagedConfigPath } from './win-security'
import { forgetKnownFiles, knownToExist } from './infra/storage/known-files'
import { adminPolicyText, signInText, userPolicyText } from './sign-in-files'
import { authEnforced, noSsoAccessAllowed } from './auth-enforcement'
import {
  embeddedAzure,
  leaseEnforced,
  lkgWriteAllowed,
  managedRankFields,
  rankAzureConfig,
  readSettingsAzure,
  resolveLeaseConfig,
  type AzureConfig,
  type RankedAzure
} from './auth-config'
import { readKeychainAzure, signInFailureText } from './auth-keychain'
import {
  MAX_SESSION_AGE_MS,
  coarseSignInFailure,
  createSignInBackoffController,
  allowedDomainLabel,
  matchAllowedDomain,
  expiryReasonAt,
  signInIdentity,
  selfServeResetAllowed,
  ssoBootstrapDecision,
  tenantMatches,
  type AuthSession
} from './auth-session-policy'
import { SignInCancelled, beginSignIn, endSignIn, signInInFlight } from './auth-sign-in-attempt'
import { openSsoUrlInForeground } from './auth-browser-focus'
import { subscribeWillQuit } from './lifecycle/quit-listeners'
import { interactiveSignIn } from './auth-interactive'
import { purgeUnvalidated, removeOtherAccounts, type PurgeDeps } from './auth-account-purge'
import { createSessionTenantResolver } from './auth-session-tenant'
import { readSpeechAuthBoundary as readVerifiedSpeechAuthBoundary } from './auth-speech-boundary'
import { isAdminManagedEnforced } from './auth-admin-policy'
import { graphTokenFailure, type GraphTokenOutcome } from './auth-graph-token-outcome'
import {
  SpeechAuthLeaseController,
  type SpeechAuthLease,
  type SpeechAuthLeaseReaders,
  type SpeechAuthSettingsObservation
} from './auth-speech-lease'

export { tenantMatches } from './auth-session-policy'
export { isAdminManagedEnforced }
export type { SpeechAuthLease, SpeechAuthLeaseReaders, SpeechAuthSettingsObservation }

// Scopes requested at sign-in: identity + read-only calendar (so the agenda can be pulled later with no
// extra consent prompt). Least privilege — Calendars.Read, never ReadWrite.
const SIGN_IN_SCOPES = ['User.Read', 'Calendars.Read', 'openid', 'profile', 'email']

/**
 * Azure AD (Microsoft Entra) sign-in gate.
 *
 * Goal (per Tony): Métis can only be used by someone signed in with a Mantu Microsoft account, so usage is attributable and tied to the user's Dust identity. Sign-in is locked to the org tenant AND the allowed email domain.
 *
 * Activation needs an Entra app registration ("Mobile and desktop applications" platform, redirect
 * `http://localhost`). Provide via env, managed-config, or Keychain service name:
 *   AZURE_CLIENT_ID        — Entra application (client) ID
 *   AZURE_TENANT_ID        — Mantu tenant ID (locks sign-in to the org)
 *   ASKTOTO_ALLOWED_DOMAIN — e.g. "mantu.com" or "mantu.com,amaris.com" (rejects accounts outside these domains)
 *
 * Until those are set, a packaged build fails closed: requireAuth() stays false and the SignInWall stays
 * up (see noSsoAccessAllowed). Unpackaged dev builds, machine-wide managed-config `allowNoSso: true`, or ASKTOTO_ALLOW_NO_SSO=1
 * on a harness launch (inspector live) keep the single-user pass-through where signIn() reports configured:false. Validated identity is encrypted to survive restarts.
 */

type Session = AuthSession

/** Env, then a usable admin triple, then the build-time default, then Keychain, then Settings, then sticky LKG. */
function rankCurrentAzure(): RankedAzure | null {
  const sticky = isStickyConfigured()
  return rankAzureConfig({
    env: {
      clientId: process.env.AZURE_CLIENT_ID,
      tenantId: process.env.AZURE_TENANT_ID,
      allowedDomain: process.env.ASKTOTO_ALLOWED_DOMAIN
    },
    ...managedRankFields(adminPolicyText(), userPolicyText()),
    embedded: embeddedAzure(),
    keychain: readKeychainAzure,
    settings: readSettingsAzure(),
    sticky,
    lkg: sticky ? readLkgConfig() : {}
  })
}

/** Env, managed policy, Keychain, Settings, then sticky-only LKG. Does not mutate sticky state. */
export function readConfig(): AzureConfig | null {
  return rankCurrentAzure()?.config ?? null
}

function sessionPath(): string {
  return join(app.getPath('userData'), 'auth-session.bin')
}

// ─── Sticky-configured flag ───────────────────────────────────────────────────
// Set only after a successful interactive sign-in. It records genuinely usable SSO rather than mere
// config resolution, keeps auth enforced through Settings edits, and clears only on authenticated sign-out.
function stickyConfiguredPath(): string {
  return join(app.getPath('userData'), 'auth-configured.flag')
}

function writeStickyConfigured(): void {
  const path = stickyConfiguredPath()
  if (!existsSync(path)) {
    try {
      writeFileSync(path, '1', { mode: 0o600 })
    } catch {
      /* best-effort */
    }
  }
  forgetKnownFiles(path)
}

function clearStickyConfigured(): void {
  const path = stickyConfiguredPath()
  try {
    if (existsSync(path)) rmSync(path)
  } catch {
    /* best-effort */
  }
  forgetKnownFiles(path)
}

function isStickyConfigured(): boolean {
  try {
    return knownToExist(stickyConfiguredPath())
  } catch {
    return false
  }
}

// ─── Last-known-good (LKG) sign-in config ─────────────────────────────────────
// LKG stores a managed or Settings sign-in. Env and Keychain are read again, so they are not stored.
function lkgConfigPath(): string {
  return join(app.getPath('userData'), 'auth-lkg-config.json')
}

function writeLkgConfig(config: AzureConfig): boolean {
  try {
    writeFileSync(
      lkgConfigPath(),
      JSON.stringify({
        clientId: config.clientId,
        tenantId: config.tenantId,
        allowedDomain: config.allowedDomain
      }),
      { mode: 0o600 }
    )
  } catch {
    return false
  }
  forgetKnownFiles(lkgConfigPath())
  const readBack = readLkgConfig()
  return (
    readBack.clientId === config.clientId &&
    readBack.tenantId === config.tenantId &&
    readBack.allowedDomain === config.allowedDomain
  )
}

function readLkgConfig(): Partial<AzureConfig> {
  try {
    const value = JSON.parse(signInText(lkgConfigPath()) ?? '')
    const clientId = String(value?.clientId || '').trim()
    const tenantId = String(value?.tenantId || '').trim()
    const allowedDomain = String(value?.allowedDomain || '')
      .trim()
      .replace(/^@/, '')
    if (clientId && tenantId && allowedDomain) return { clientId, tenantId, allowedDomain }
  } catch {
    /* absent / unreadable / malformed — no recovery config */
  }
  return {}
}

function clearLkgConfig(): void {
  const path = lkgConfigPath()
  try {
    if (existsSync(path)) rmSync(path)
  } catch {
    /* best-effort */
  }
  forgetKnownFiles(path)
}

function msalCachePath(): string {
  return join(app.getPath('userData'), 'msal-cache.bin')
}

/** Durable write; a held file is written later. `bestEffort` is for the read-path migrations, which retry next launch. */
function writeSecretFileAtomically(path: string, blob: Buffer, bestEffort = false): void {
  try {
    saveKeepingNewest(path, blob, 0o600)
  } catch (e) {
    if (!bestEffort) throw e
  }
}

/**
 * An MSAL token cache persisted to disk, encrypted at rest (same discipline as saveSession + the API-key vault).
 * File backend in dev, safeStorage in prod; a file written by safeStorage is re-saved with the current backend on
 * first read. This is what lets a Graph access token survive past the interactive sign-in, so getGraphToken() can
 * acquireTokenSilent later (e.g. to read the calendar). Never logged.
 */
export function makeCachePlugin(): ICachePlugin {
  let cacheFileRead = false // set by beforeCacheAccess; afterCacheAccess never creates the file for an emptied store
  return {
    beforeCacheAccess: async (ctx: TokenCacheContext): Promise<void> => {
      let json: string | null = null
      try {
        const buf = heldBytes(msalCachePath()) ?? readFileSync(msalCachePath())
        cacheFileRead = true
        if (usesMasterKeyBackend()) {
          try {
            json = decryptSecret(buf)
          } catch {
            /* not AES-GCM format: try safeStorage below when allowed */
          }
        }
        // Fallback / migration: try safeStorage (old installs or Windows DPAPI prod path). Skipped when
        // the master-key backend (file keystore or macOS Keychain master key) is in force so an old
        // safeStorage-wrapped token cannot re-open a signature-bound Keychain prompt on an unsigned build.
        if (json === null && !usesMasterKeyBackend() && safeStorage.isEncryptionAvailable()) {
          try {
            json = safeStorage.decryptString(buf)
          } catch {
            /* not a safeStorage blob either */
          }
        }
        // Reverse migration (mirrors loadSession): the cache may have been written by a build that
        // used the master-key backend on a platform that now uses safeStorage. Without this the Graph token
        // cache is dropped on upgrade and the user must re-authenticate interactively.
        if (json === null && !usesMasterKeyBackend()) {
          try {
            json = decryptSecret(buf)
          } catch {
            /* not AES-GCM either, or the key is unrecoverable */
          }
        }
      } catch {
        cacheFileRead = false // no cache yet, or sign-out removed it
      }
      ctx.tokenCache.deserialize(json ?? EMPTY_TOKEN_CACHE) // disk is the authority, see auth-token-cache.ts
    },
    afterCacheAccess: async (ctx: TokenCacheContext): Promise<void> => {
      if (!ctx.cacheHasChanged) return
      try {
        const json = ctx.tokenCache.serialize()
        if (!cacheFileRead && !tokenCacheHasEntries(json)) return
        const blob = usesMasterKeyBackend()
          ? encryptSecret(json)
          : safeStorage.isEncryptionAvailable()
            ? safeStorage.encryptString(json)
            : null
        if (blob) writeSecretFileAtomically(msalCachePath(), blob)
      } catch {
        /* best-effort: token simply won't persist this run */
      }
    }
  }
}

/** Lazy CJS accessor for @azure/msal-node. NOT `await import()`: the main process is bytecode-compiled,
 *  and dynamic import throws "A dynamic import callback was not specified" under bytecode — which crashed
 *  SSO sign-in + Graph token refresh in the built app. A plain `require()` IS bytecode-safe (updater.ts
 *  ships the same pattern), and unlike the previous static import it keeps msal's ~27ms require tree off
 *  every boot for installs that never configure Azure SSO. */
function msal(): typeof import('@azure/msal-node') {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('@azure/msal-node') as typeof import('@azure/msal-node')
}

/** Build a PublicClientApplication wired to the encrypted on-disk token cache. */
export async function makePca(cfg: AzureConfig): Promise<PublicClientApplication> {
  return new (msal().PublicClientApplication)({
    auth: { clientId: cfg.clientId, authority: `https://login.microsoftonline.com/${cfg.tenantId}` },
    cache: { cachePlugin: makeCachePlugin() }
  })
}

/** Graph token preserving the difference between missing setup, interaction and outage (getGraphToken below is the legacy token-only form). */
export async function getGraphTokenOutcome(scopes: string[]): Promise<GraphTokenOutcome> {
  try {
    const cfg = readConfig()
    if (!cfg) return { ok: false, reason: 'not_configured' }
    const pca = await makePca(cfg)
    const accounts = await pca.getTokenCache().getAllAccounts()
    // Bind to the validated session account, NOT accounts[0]: a stray cached account must never read another user's data.
    loadSession()
    const account = accounts.find((a) => (a.username || '').toLowerCase() === (session?.email || '').toLowerCase())
    if (!account) return { ok: false, reason: 'no_account' }
    const result = await pca.acquireTokenSilent({ account, scopes, forceRefresh: false })
    return result?.accessToken ? { ok: true, token: result.accessToken } : { ok: false, reason: 'interaction_required' }
  } catch (error) {
    return graphTokenFailure(error, () => msal().InteractionRequiredAuthError)
  }
}

export async function getGraphToken(scopes: string[]): Promise<string | null> {
  const o = await getGraphTokenOutcome(scopes)
  return o.ok ? o.token : null
}

let session: Session | null = null
let loaded = false
let loadedForUserData: string | null = null
let speechAuthSessionEpoch = 0
/** Profile replacement only. Sign-out, expiry and quit advance `speechAuthSessionEpoch` and leave this alone. */
let profileBoundaryEpoch = 0
export const authProfileBoundary = (): number => profileBoundaryEpoch
let speechAuthLeaseController: SpeechAuthLeaseController
let suspendedSpeechAuthProfilePath: string | null = null

export function invalidateSpeechAuthLease(): void {
  speechAuthLeaseController.invalidate()
}

export function configureSpeechAuthLeaseReaders(readers: SpeechAuthLeaseReaders): void {
  speechAuthLeaseController.configureReaders(readers)
}

export function resetSpeechAuthLeaseReaders(): void {
  speechAuthLeaseController.resetReaders()
}

export function subscribeSpeechAuthLeaseInvalidation(listener: () => void): () => void {
  return speechAuthLeaseController.subscribe(listener)
}

export function observeSpeechAuthSettings(
  observation: SpeechAuthSettingsObservation,
  policyPathsRevision: string
): void {
  speechAuthLeaseController.observeSettings(observation, policyPathsRevision)
}

export function resetSpeechAuthProfile(): void {
  profileBoundaryEpoch += 1
  invalidateSpeechAuthLease()
  suspendedSpeechAuthProfilePath = app.getPath('userData')
  session = null
  loaded = false
  loadedForUserData = null
  speechAuthSessionEpoch += 1
  try {
    sessionClearedHandler?.()
  } catch (e) {
    mainLog.warn('[auth] session teardown failed:', e instanceof Error ? e.message : String(e))
  }
}

/** Call after the profile archive/path switch has completed. This releases the pre-archive reload
 * suspension so the next boundary can read only the new profile's session file. */
export function completeSpeechAuthProfileReset(): void {
  forgetKnownFiles(app.getPath('userData'))
  profileBoundaryEpoch += 1
  suspendedSpeechAuthProfilePath = null
  session = null
  loaded = false
  loadedForUserData = null
  speechAuthSessionEpoch += 1
  invalidateSpeechAuthLease()
}

const signInBackoff = createSignInBackoffController()

export function signInBackoffRemainingMs(now = Date.now()): number {
  return signInBackoff.remainingMs(now)
}

setAuditActor(() => auditSubjectId(session?.email)) // hash only; the raw address never enters the audit
const REVALIDATE_INTERVAL_MS = 30 * 60 * 1000 // 30 min
let revalidationTimer: ReturnType<typeof setInterval> | null = null
let revalidationKick: ReturnType<typeof setTimeout> | null = null
let releaseRevalidationQuit: (() => void) | null = null
let sessionClearedHandler: (() => void) | null = null

/**
 * Register main's teardown for "the session is gone" (index.ts's revokePrivilegedSurface). auth.ts must
 * not import window modules, so the teardown is injected. It hangs off clearSession(), which also covers
 * max-age eviction and the re-validation sweep, not only the sign-out IPC handler.
 */
export function setSessionClearedHandler(fn: () => void): void {
  sessionClearedHandler = fn
}

/** Drop the current session from memory AND disk (mirrors the stale-domain / sign-out clear path). */
function clearSession(): void {
  invalidateSpeechAuthLease()
  speechAuthSessionEpoch += 1
  session = null
  forgetHeldWrite(sessionPath())
  forgetHeldWrite(msalCachePath())
  try {
    if (existsSync(sessionPath())) rmSync(sessionPath())
  } catch {
    /* best-effort */
  }
  // Drop the Graph token cache alongside the identity, so sign-out/expiry also revokes calendar access.
  try {
    if (existsSync(msalCachePath())) rmSync(msalCachePath())
  } catch {
    /* best-effort */
  }
  // Last, and never fatal: a half-cleared session (identity gone from memory but still on disk because a
  // window refused to close) would be strictly worse than a surface that outlived it.
  try {
    sessionClearedHandler?.()
  } catch (e) {
    mainLog.warn('[auth] session teardown failed:', e instanceof Error ? e.message : String(e))
  }
}

/**
 * Probe the persisted refresh token against the server for the re-validation sweep. Distinguishes a
 * genuine server-side revocation from a benign/transient failure so we only sign the user out when the
 * token is ACTUALLY rejected:
 *  - 'valid'   — the refresh token still works (forceRefresh hits the server)
 *  - 'revoked' — the server explicitly rejected it (interaction required / invalid_grant) → sign out
 *  - 'unknown' — inconclusive (offline, transient, no cached account) → KEEP the session
 *
 * This is the fix for the silent-sign-out bug: getGraphToken() collapses every failure (offline,
 * empty cache, network blip) to null, so re-validating off it would log out users who just lost wifi.
 */
async function probeRefreshToken(): Promise<'valid' | 'revoked' | 'unknown'> {
  const cfg = readConfig()
  if (!cfg) return 'unknown'
  try {
    const pca = await makePca(cfg)
    const accounts = await pca.getTokenCache().getAllAccounts() // nothing cached to probe → no account → 'unknown', not a revocation
    loadSession()
    const account = accounts.find((a) => (a.username || '').toLowerCase() === (session?.email || '').toLowerCase())
    if (!account) return 'unknown'
    // forceRefresh: actually exercise the refresh token against the server (vs returning a cached AT).
    const result = await pca.acquireTokenSilent({ account, scopes: ['User.Read'], forceRefresh: true })
    return result?.accessToken ? 'valid' : 'unknown'
  } catch (e) {
    // Only an explicit server rejection means the token is revoked. Network/transient/client errors
    // are inconclusive and must NOT sign the user out.
    const name = (e as { name?: string } | null)?.name ?? ''
    const code = (e as { errorCode?: string } | null)?.errorCode ?? ''
    if (name === 'InteractionRequiredAuthError' || /invalid_grant|interaction_required/i.test(`${name} ${code}`)) {
      return 'revoked'
    }
    return 'unknown'
  }
}

/**
 * Post-startup + periodic re-validation. Checks local max-age + config domain + tenant match first,
 * then probes the persisted MSAL refresh token. Only an EXPLICIT server-side revocation clears the
 * session — an offline or transient failure leaves the user signed in (see probeRefreshToken).
 */
async function revalidateSession(): Promise<void> {
  loadSession()
  if (!session) return
  const owner = session
  const ownerEpoch = speechAuthSessionEpoch
  const ownerProfile = app.getPath('userData')
  const reason = expiryReasonAt(session, readConfig(), Date.now())
  if (reason) {
    clearSession()
    auditLog('auth.expired', { reason })
    return
  }
  const result = await probeRefreshToken()
  // Sign-in, sign-out and profile recovery can replace this owner while MSAL is pending. A stale
  // rejection must not clear the replacement session, its cache or its privileged surfaces.
  if (session !== owner || speechAuthSessionEpoch !== ownerEpoch || app.getPath('userData') !== ownerProfile) return
  if (result === 'revoked') {
    clearSession()
    auditLog('auth.refresh_failed', {})
  } else if (result === 'valid') {
    // Entra confirmed the refresh token is still valid: extend the local session timestamp
    // in place so active users stay signed in across app restarts without re-authenticating.
    const refreshed: Session = { ...owner, at: Date.now() }
    session = refreshed
    persistSessionBlob(refreshed)
  }
}

function stopRevalidationTimer(): void {
  if (revalidationKick) clearTimeout(revalidationKick)
  if (revalidationTimer) clearInterval(revalidationTimer)
  revalidationKick = revalidationTimer = null
  // Keep the will-quit subscription. Releasing it made the next authStatus call app.on again,
  // and auth-revalidation-timer.test.ts requires one registration across stop and restart.
  // stopAuthRevalidationForQuit still clears the kick and the interval before app.exit.
}

export function stopAuthRevalidationForQuit(): void {
  stopRevalidationTimer()
}
function ensureRevalidationTimer(): void {
  if (revalidationTimer) return
  const sweep = (): void => {
    revalidateSession().catch(() => {
      /* re-validation is best-effort */
    })
  }
  revalidationKick = setTimeout(sweep, 10_000)
  if (typeof revalidationKick.unref === 'function') revalidationKick.unref()
  revalidationTimer = setInterval(sweep, REVALIDATE_INTERVAL_MS)
  if (typeof revalidationTimer.unref === 'function') revalidationTimer.unref()
  if (releaseRevalidationQuit) return
  try {
    releaseRevalidationQuit = subscribeWillQuit(app, stopRevalidationTimer)
  } catch {
    /* app may be unavailable (e.g. tests) */
  }
}

function loadSession(): void {
  const currentUserData = app.getPath('userData')
  if (suspendedSpeechAuthProfilePath === currentUserData) {
    loaded = true
    loadedForUserData = currentUserData
    session = null
    return
  }
  if (suspendedSpeechAuthProfilePath !== null) suspendedSpeechAuthProfilePath = null
  if (loaded && loadedForUserData === currentUserData) return
  if (loaded && loadedForUserData !== currentUserData) {
    resetSpeechAuthProfile()
    suspendedSpeechAuthProfilePath = null
  }
  loaded = true
  loadedForUserData = currentUserData
  try {
    const buf = heldBytes(sessionPath()) ?? readFileSync(sessionPath())
    let json: string | null = null

    // Try the master-key backend first (dev/QA file keystore AND packaged macOS login-Keychain master key).
    if (usesMasterKeyBackend()) {
      try {
        json = decryptSecret(buf)
      } catch {
        /* not AES-GCM format: try safeStorage below only when master-key mode is off */
      }
    }
    // Fallback / migration: try safeStorage only when master-key backend is NOT in force (e.g. Windows DPAPI).
    // Skipping safeStorage when ASKTOTO_LOCAL_KEYSTORE=1 or ASKTOTO_MAC_KEYCHAIN_KEY=1 avoids hidden Keychain
    // dialogs on unsigned/ad-hoc macOS builds.
    if (
      json === null &&
      !usesMasterKeyBackend() &&
      process.env.ASKTOTO_LOCAL_KEYSTORE !== '1' &&
      safeStorage.isEncryptionAvailable()
    ) {
      try {
        json = safeStorage.decryptString(buf)
      } catch {
        /* not a safeStorage blob */
      }
    }
    // Reverse migration: this file may have been written by a build that used the file/master-key backend
    // on a platform that now uses safeStorage (Windows DPAPI). Without this the AES-GCM blob is never tried
    // and every upgrading user is silently signed out.
    if (json === null && !usesMasterKeyBackend()) {
      try {
        json = decryptSecret(buf)
      } catch {
        /* not AES-GCM either, or the file key is unrecoverable */
      }
      if (json !== null && safeStorage.isEncryptionAvailable())
        writeSecretFileAtomically(sessionPath(), safeStorage.encryptString(json), true)
    }
    if (json === null) throw new SyntaxError('undecodable session file')
    session = JSON.parse(json) as Session
  } catch (e) {
    // Absent is the normal signed-out state; a PRESENT file that cannot be read is audited (class only).
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') auditLog('auth.session_unreadable', {})
    session = null
  }
  // Treat the file as a CACHE: a session past the max local age is evicted on read (memory + disk),
  // forcing fresh interactive sign-in. (Config re-validation, domain and tenant, needs cfg and runs in
  // authStatus and the sweep.)
  if (session && expiryReasonAt(session, null, Date.now(), MAX_SESSION_AGE_MS) === 'max_age') {
    clearSession()
    auditLog('auth.expired', { reason: 'max_age' })
  }
}

function persistSessionBlob(s: Session): void {
  // Always persist using the active encrypted backend:
  // - dev/QA file keystore or packaged macOS login-Keychain master key (`usesMasterKeyBackend()`)
  // - Windows DPAPI / OS safeStorage otherwise
  try {
    const json = JSON.stringify(s)
    const blob = usesMasterKeyBackend()
      ? encryptSecret(json)
      : safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(json)
        : null
    if (blob) writeSecretFileAtomically(sessionPath(), blob)
  } catch (e) {
    // Session persisted to memory only: sign-in still works for this run, but log the class/reason
    // without logging session contents (email/name/tokens).
    mainLog.warn(
      '[auth] failed to persist session to disk (in-memory only this run):',
      e instanceof Error ? e.message : String(e)
    )
  }
}

function saveSession(s: Session): void {
  // Replacing an authenticated session is also an owner boundary. Tear down any meeting or
  // interactive microphone capture bound to the previous session before advancing its generation.
  if (session) {
    try {
      sessionClearedHandler?.()
    } catch (e) {
      mainLog.warn('[auth] prior-session teardown failed:', e instanceof Error ? e.message : String(e))
    }
  }
  invalidateSpeechAuthLease()
  speechAuthSessionEpoch += 1
  session = s
  suspendedSpeechAuthProfilePath = null
  loaded = true
  loadedForUserData = app.getPath('userData')
  persistSessionBlob(s)
}

export function authStatus(): AuthStatus {
  loadSession()
  const cfg = readConfig()
  // The persisted session is a CACHE, not the authority. Drop it — from memory AND disk — once it
  // exceeds the max local age OR (config changed) no longer matches the allowed domain or tenant, so a
  // stale session can't linger in auth-session.bin past the `loaded` latch. This also catches a session
  // that crosses the max-age boundary mid-run (loadSession only runs once).
  if (session) {
    const reason = expiryReasonAt(session, cfg, Date.now())
    if (reason) {
      clearSession()
      auditLog('auth.expired', { reason })
    }
  }
  // Bootstrap the background re-validation sweep on first status check (idempotent).
  ensureRevalidationTimer()
  return {
    configured: !!cfg,
    signedIn: !!session,
    email: session?.email,
    name: session?.name,
    domain: cfg ? allowedDomainLabel(cfg.allowedDomain) : undefined,
    // Lets the renderer gate the SignInWall even when `configured` is false (e.g. sticky-configured
    // survives a cleared Settings azure block, or a packaged build has no SSO at all) — mirrors
    // requireAuth()'s own enforcement check exactly, so the wall and the IPC gate can never disagree
    // about whether sign-in is required.
    enforced: authEnforced() || isStickyConfigured() || (!cfg && !noSsoAccessAllowed())
  }
}

/** Main-process trust gate; sticky configuration survives Settings edits and clears only on sign-out. */
export function requireAuth(): boolean {
  const s = authStatus()
  if (authEnforced()) return s.signedIn
  if (isStickyConfigured()) return s.signedIn
  if (!s.configured) return noSsoAccessAllowed() || s.signedIn
  return s.signedIn
}
/** Main-owned auth identity generation. It advances whenever the authenticated session is saved or cleared. */
export const authSessionGeneration = (): number => speechAuthSessionEpoch
export const sessionTenant = createSessionTenantResolver({
  session: () => session,
  config: readConfig,
  accounts: async (cfg) => (await makePca(cfg)).getTokenCache().getAllAccounts()
})
export const authTenantId = (): string | null => sessionTenant.tenantId()
export const captureAuthSessionBoundary = () => speechAuthLeaseController.captureSessionBoundary(requireAuth)
speechAuthLeaseController = new SpeechAuthLeaseController({
  prepareSession: loadSession,
  readSession: () => session,
  readSessionEpoch: () => speechAuthSessionEpoch,
  readProfilePath: () => app.getPath('userData'),
  readBoundary: (readers) =>
    readVerifiedSpeechAuthBoundary(readers, {
      readProfilePath: () => app.getPath('userData'),
      readAdminPath: adminManagedConfigPath,
      readSession: () => session,
      resolveConfig: resolveLeaseConfig,
      isEnforced: leaseEnforced
    }),
  validateSession: (config) => {
    if (session && expiryReasonAt(session, config, Date.now()) !== null) {
      clearSession()
      auditLog('auth.expired', { reason: 'policy' })
    }
  },
  sessionIsValid: (current, config, now) => expiryReasonAt(current, config, now) === null
})

export function refreshSpeechAuthLease(): Promise<SpeechAuthLease | null> {
  return speechAuthLeaseController.refresh()
}

export function isSpeechAuthLeaseCurrent(lease: SpeechAuthLease | null): boolean {
  return speechAuthLeaseController.isCurrent(lease)
}

const purgeDeps: PurgeDeps = {
  hasSession: () => (loadSession(), !!session),
  wipeCache: () => {
    forgetHeldWrite(msalCachePath())
    rmSync(msalCachePath(), { force: true })
  }
}

export async function signIn(opts?: { beforeOpenBrowser?: () => void }): Promise<SignInResult> {
  const ranked = rankCurrentAzure()
  const cfg = ranked?.config ?? null
  if (!cfg || !ranked) {
    // Dev / explicit single-user opt-out: nothing to sign in to, let the user proceed. A packaged build
    // with no SSO config fails closed instead (noSsoAccessAllowed), and says what is missing.
    if (noSsoAccessAllowed()) return { ok: true, configured: false }
    return {
      ok: false,
      configured: false,
      error: 'Microsoft sign-in is not configured on this device. Ask IT to deploy the Métis SSO configuration.'
    }
  }

  // One interactive flow at a time (auth-sign-in-attempt.ts): say so instead of opening a second browser.
  if (signInInFlight()) return { ok: false, configured: true, error: 'A sign-in is already in progress.' }
  const waitMs = signInBackoffRemainingMs()
  if (waitMs > 0) {
    return {
      ok: false,
      configured: true,
      error: `Too many failed sign-in attempts. Try again in ${Math.ceil(waitMs / 1000)}s.`
    }
  }
  beginSignIn()
  try {
    // PCA is wired to the encrypted on-disk token cache (makePca): the Graph token survives for calendar reads.
    const pca = await makePca(cfg)
    // The browser flow, as in Novance Desktop: auth-interactive.ts (timeout and the wall's Cancel included).
    // Yield the always-on-top overlay and explicitly activate the default browser so SSO opens in the foreground.
    const result = await interactiveSignIn(
      pca,
      SIGN_IN_SCOPES,
      (url) =>
        openSsoUrlInForeground(url, {
          openExternal: (target, openOpts) => shell.openExternal(target, openOpts),
          beforeOpenBrowser: opts?.beforeOpenBrowser
        }),
      undefined,
      {
        isValidatedAccount: (username) =>
          purgeDeps.hasSession() && username.toLowerCase() === session?.email.toLowerCase(),
        purge: (account) => purgeUnvalidated(pca, account, purgeDeps),
        pkce: () => new (msal().CryptoProvider)().generatePkceCodes()
      }
    )

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const claims = (result.idTokenClaims || {}) as any
    // Non-string claims must not throw before the tenant and domain gates purge the cache.
    const { email, tid } = signInIdentity(result.account?.username, claims)

    // The sign-in already persisted this account's Graph tokens to the encrypted cache. If we then REJECT the
    // account (wrong tenant/domain), purge it so a disallowed account's tokens never linger.
    const purgeRejected = (): Promise<void> => purgeUnvalidated(pca, result.account ?? null, purgeDeps)
    // Case-folded compare: Entra issues `tid` as a lowercase GUID, but the portal's "Directory (tenant)
    // ID" is routinely pasted in uppercase. A raw !== turned that casing difference into a permanent
    // lockout — the config still counts as configured, so the wall stays up and Settings stays locked
    // while every retry denies again. expectedTenant is logged for a re-readable file source only.
    // Env and Keychain ids stay out of the audit (the user-facing string is unchanged).
    if (!tenantMatches(tid, cfg.tenantId)) {
      await purgeRejected()
      const expected = lkgWriteAllowed(ranked.source) ? cfg.tenantId : undefined
      auditLog('auth.denied', redactedSignInDenial(cfg.allowedDomain, email, tid, expected))
      return { ok: false, configured: true, error: 'That account is outside your organization.' }
    }
    const matchedDomain = matchAllowedDomain(email, cfg.allowedDomain)
    if (!matchedDomain) {
      await purgeRejected()
      auditLog('auth.denied', redactedSignInDenial(cfg.allowedDomain, email, tid))
      return { ok: false, configured: true, error: `Use your @${allowedDomainLabel(cfg.allowedDomain)} account.` }
    }

    saveSession({ email, name: result.account?.name, domain: matchedDomain, tid, at: Date.now() })
    // The cache is shared: nothing but this validated account stays in it (earlier unvalidated attempts go).
    await removeOtherAccounts(pca, result.account ?? null)
    if (!lkgWriteAllowed(ranked.source) || writeLkgConfig(cfg)) writeStickyConfigured()
    auditLog('auth.signin', { domain: matchedDomain })
    signInBackoff.recordSignInSuccess()
    return { ok: true, configured: true, email }
  } catch (e) {
    // The user's own cancel from the wall: no backoff, no failure audit.
    if (e instanceof SignInCancelled) return { ok: false, configured: true, error: e.message }
    signInBackoff.recordSignInFailure()
    auditLog('auth.signin_failed', { reason: coarseSignInFailure(e), consecutive: signInBackoff.failures })
    return { ok: false, configured: true, error: signInFailureText(lkgWriteAllowed(ranked.source), e, cfg) }
  } finally {
    // Always release the latch, whatever the outcome, so a failed attempt never wedges sign-in.
    endSignIn()
  }
}

/**
 * MQA-107 escape hatch — the recovery the ledger's own item 2 calls for, reachable through the existing
 * (requireAuth-ungated) signOut IPC so it works even while requireAuth() is blocking settingsSet.
 *
 * A syntactically-valid but factually-WRONG self-serve tenant GUID (a digit-swap typo, or another
 * tenant's GUID copy-pasted by mistake) passes the shape check (TENANT_GUID_RE), so readConfig() reports
 * configured:true while signIn()'s `tid` compare fails on every attempt — the SignInWall replaces the
 * whole app and the Settings ID fields lock behind it, with no in-app way back (regression of MQA-027).
 * Clearing the three self-serve azure* Settings drops the install back to unenforced+usable so the IDs
 * can be re-entered. The LKG recovery path can't help here: it only exists after a genuine prior sign-in.
 *
 * Gated so it can ONLY rescue the genuine self-serve first-time brick, never loosen a real lock:
 *  - NO live session — the ledger's own gate; never reset out from under a signed-in user.
 *  - NOT env/managed-forced requireAuth (authEnforced) — an org that hard-requires auth stays locked.
 *  - NOT admin-trusted managed-config (isAdminManagedEnforced) — an IT-locked fleet can't be reset here.
 *  - NOT sticky-configured — a device that already had a genuine sign-in isn't bricked (it has the LKG
 *    recovery path, and sticky would keep enforcement up regardless), so clearing Settings there would
 *    only destroy a known-good config. This targets exactly the never-signed-in typo case.
 * Returns true only when it actually cleared a self-serve config. Exported for auth.test.ts.
 */
export function resetSelfServeSso(): boolean {
  loadSession()
  const s = readSettingsAzure()
  const allowed = selfServeResetAllowed({
    hasSession: !!session,
    enforced: authEnforced(),
    adminManaged: isAdminManagedEnforced(),
    sticky: isStickyConfigured(),
    hasSelfServeFields: Boolean(s.clientId || s.tenantId || s.allowedDomain)
  })
  if (!allowed) return false
  invalidateSpeechAuthLease()
  setSettings({ azureClientId: '', azureTenantId: '', azureAllowedDomain: '' })
  // This path writes settings directly (store.setSettings), bypassing the settingsSet IPC handler, so
  // mirror the 'settings.changed' audit that handler would emit — the cleared keys, for parity/traceability.
  auditLog('settings.changed', { keys: ['azureClientId', 'azureTenantId', 'azureAllowedDomain'], reason: 'sso_reset' })
  return true
}

/**
 * MQA-066 — may the renderer write the three self-serve azure fields while `requireAuth()` is false?
 *
 * The dead end this exists for: managed-config (or ASKTOTO_REQUIRE_AUTH) says `requireAuth: true` but
 * supplies no tenant. `authEnforced()` alone raises the SignInWall, `signIn()` short-circuits with
 * `{ok:true, configured:false}`, and the wall's own message — the one the code writes precisely so the
 * user is not "silently stranded … with no way forward" — sends them to Settings. That screen is behind
 * the wall, and even reached, `settingsSet` starts with `if (!requireAuth()) return`, so the IDs would be
 * typed and silently not persist. The machine is unusable with no in-app recovery.
 *
 * Deliberately NOT also gated on `readConfig() === null`. That was the first shape of this fix and it
 * only moved the brick one step later: the user types a tenant GUID, fat-fingers a digit, and now a
 * config resolves — so the bootstrap closes, every sign-in fails the tenant compare, and MQA-107's reset
 * hatch is unavailable because it (correctly) refuses to touch an `authEnforced()` fleet. Bricked again,
 * one step further along. Letting the fields stay writable until a sign-in actually succeeds is what
 * makes the remedy the wall names a real one.
 *
 * The two conditions that remain are the load-bearing ones:
 *  - NO live session, and enforcement actually on. Otherwise the normal authed path applies, or the wall
 *    is self-serve and already has the MQA-107 reset hatch.
 *  - NOT sticky-configured. A device where a genuine interactive sign-in has succeeded must never let an
 *    unauthenticated renderer point SSO at a different tenant — that is the attack `isStickyConfigured`
 *    exists to stop, and this must not reopen it.
 *
 * The F-01 packaged no-SSO wall is deliberately NOT a bootstrap case: if it were, any local user could lift
 * that wall by pointing SSO at a tenant they control. It is unlocked by machine-wide managed-config instead
 * (Entra IDs, or `allowNoSso`), which only an administrator can write.
 *
 * Why widening it is still safe. Writing these fields cannot lift enforcement: `authEnforced()` reads
 * env and managed-config only, and never these. It cannot override an org deployment either: `readConfig`
 * resolves env → managed → Keychain → settings, so an admin azure block makes the write inert.
 * The caller (index.ts's settingsSet) additionally narrows the patch to exactly these three keys, so no
 * other privileged setting rides along. The whole reachable effect is: a device that has NEVER signed in
 * successfully, and is walled, can set or correct its own self-serve tenant.
 */
export function ssoBootstrapAllowed(): boolean {
  loadSession()
  return ssoBootstrapDecision({
    hasSession: !!session,
    enforced: authEnforced(),
    sticky: isStickyConfigured()
  })
}

export function signOut(): void {
  invalidateSpeechAuthLease()
  // Load session before clearing so we can detect a genuine (authenticated) sign-out.
  // The sticky-configured flag + LKG recovery config are cleared only when there was a real active
  // session — a bare signOut() call with no session must NOT clear them (prevents an attacker from
  // calling signOut() to drop the sticky flag/LKG and then clearing Settings to bypass or brick auth).
  // Cleared in lockstep: enforcement being intentionally lifted means its recovery record goes too;
  // both are re-established on the next successful sign-in.
  loadSession()
  const wasSignedIn = !!session
  clearSession()
  if (wasSignedIn) {
    clearStickyConfigured()
    clearLkgConfig()
  } else {
    // No live session: the only caller reaching signOut() here is the SignInWall's "Reset Microsoft
    // sign-in setup" escape hatch (Settings is unreachable behind the wall). Clear a self-serve azure*
    // config that bricked the app with a well-formed-but-wrong tenant GUID (MQA-107) so it falls back to
    // usable. resetSelfServeSso() enforces every gate (self-serve only, never an IT/env lock) and no-ops
    // when they don't hold, so a routine already-signed-out signOut() stays a no-op.
    resetSelfServeSso()
  }
  auditLog('auth.signout')
}
