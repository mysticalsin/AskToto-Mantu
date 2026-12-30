import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app, safeStorage, webContents } from 'electron'
import { OwnerSessionRefSchema } from '@shared/contracts/owner-session'
import type { OwnerSessionRef, OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import { authSessionGeneration, authStatus, authTenantId } from '../auth'
import { decryptSecret, encryptSecret, isMacKeychainKeyMode } from '../secrets'

/** Structural stand-in for Electron.WebFrameMain so tests can use plain objects. */
export interface FrameLike {
  readonly processId: number
  readonly routingId: number
}

export type OwnerSessionValidation =
  | { ok: true }
  | { ok: false; reason: 'stale-auth' | 'wrong-owner' | 'wrong-frame' | 'stale-context' | 'revoked' | 'unknown' }

export interface OwnerSessionAuthority {
  mint(frame: FrameLike, contextRevision: number): OwnerSessionRef | null
  validate(ref: OwnerSessionRef, frame: FrameLike): OwnerSessionValidation
  /** Read-only: the live ref for the frame under the current auth, or null. Never mints, drops or revokes. */
  current(frame: FrameLike): OwnerSessionRef | null
  /** Read-only: the signed-in owner's key right now, or null while signed out or before the salt has loaded. */
  currentOwnerKey(): string | null
  /** Read-only: the verified tenant's key right now, or null while signed out, before the salt has loaded, or when the tenant is unknown. */
  currentTenantKey(): string | null
  revokeAll(reason: OwnerSessionRevokeReason): void
  revokeFrame(webContentsId: number, reason: OwnerSessionRevokeReason): void
  onRevoked(cb: (ref: OwnerSessionRef, reason: OwnerSessionRevokeReason) => void): () => void
}

export interface OwnerSessionAuthorityDeps {
  identityId(): string | null
  /** The verified sign-in tenant id (Entra `tid`), or null while signed out or when it is unknown. */
  tenantId(): string | null
  authGeneration(): number
  currentContextRevision(): number
  salt(): Buffer | null
  webContentsIdOf(frame: FrameLike): number | null
  now?(): number
  uuid?(): string
}

const KEY_CONTEXT = 'metis.owner-key.v1\0'
const TENANT_KEY_CONTEXT = 'metis.tenant-key.v1\0'
const SALT_BYTES = 32
const REVOKED_CAP = 256

/** HMAC-SHA256(salt, context + identity id), lowercase hex. Never contains the identity id. */
export function deriveOwnerKey(salt: Buffer, identityId: string): string {
  return createHmac('sha256', salt)
    .update(KEY_CONTEXT + identityId)
    .digest('hex')
}

/** HMAC-SHA256(salt, context + tenant id), lowercase hex. A different context from the owner key, so the two never collide. */
export function deriveTenantKey(salt: Buffer, tenantId: string): string {
  return createHmac('sha256', salt)
    .update(TENANT_KEY_CONTEXT + tenantId)
    .digest('hex')
}

function sameRef(a: OwnerSessionRef, b: OwnerSessionRef): boolean {
  return (
    a.v === b.v &&
    a.ownerKey === b.ownerKey &&
    a.tenantKey === b.tenantKey &&
    a.authGeneration === b.authGeneration &&
    a.sessionId === b.sessionId &&
    a.frameOwner === b.frameOwner &&
    a.contextRevision === b.contextRevision &&
    a.issuedAt === b.issuedAt
  )
}

interface LiveEntry {
  readonly ref: OwnerSessionRef
  readonly webContentsId: number
}

export function createOwnerSessionAuthority(deps: OwnerSessionAuthorityDeps): OwnerSessionAuthority {
  const RETIRED_CAP = 256
  const RETIRED_PER_FRAME_CAP = 64
  const REFUSED_MESSAGE = 'owner-session-refused'

  const now = deps.now ?? Date.now
  const uuid = deps.uuid ?? randomUUID
  const live = new Map<string, LiveEntry>()
  const byFrame = new Map<string, string>()
  // Superseded entries kept until revoked, so revocation can notify the exact retained refs.
  const retired = new Map<string, LiveEntry>()
  const revoked = new Set<string>()
  const listeners = new Set<(ref: OwnerSessionRef, reason: OwnerSessionRevokeReason) => void>()

  const currentOwnerKey = (): string | null => {
    const identity = deps.identityId()
    const salt = deps.salt()
    return identity && salt ? deriveOwnerKey(salt, identity) : null
  }

  const currentTenantKey = (): string | null => {
    const tenant = deps.tenantId()
    const salt = deps.salt()
    return tenant && salt ? deriveTenantKey(salt, tenant) : null
  }

  const remember = (sessionId: string): void => {
    revoked.add(sessionId)
    while (revoked.size > REVOKED_CAP) {
      const oldest = revoked.values().next().value
      if (oldest === undefined) break
      revoked.delete(oldest)
    }
  }

  const drop = (entry: LiveEntry): void => {
    live.delete(entry.ref.sessionId)
    if (byFrame.get(entry.ref.frameOwner) === entry.ref.sessionId) byFrame.delete(entry.ref.frameOwner)
  }

  const retiredCountFor = (frameOwner: string): number => {
    let count = 0
    for (const entry of retired.values()) {
      if (entry.ref.frameOwner === frameOwner) count += 1
    }
    return count
  }

  const revokeMatching = (match: (entry: LiveEntry) => boolean, reason: OwnerSessionRevokeReason): void => {
    // Retired entries first (oldest first), then live ones.
    const hit = [...retired.values(), ...live.values()].filter(match)
    for (const entry of hit) {
      drop(entry)
      retired.delete(entry.ref.sessionId)
      remember(entry.ref.sessionId)
    }
    for (const entry of hit) {
      for (const listener of [...listeners]) {
        try {
          listener(entry.ref, reason)
        } catch {
          // a throwing listener must not stop the others
        }
      }
    }
  }

  return {
    currentOwnerKey,
    currentTenantKey,
    mint(frame, contextRevision) {
      const ownerKey = currentOwnerKey()
      if (!ownerKey) return null
      const tenantKey = currentTenantKey()
      if (!tenantKey) return null
      const webContentsId = deps.webContentsIdOf(frame)
      if (webContentsId === null) return null
      if (!Number.isSafeInteger(frame.processId) || !Number.isSafeInteger(frame.routingId)) return null
      const frameOwner = `${frame.processId}:${frame.routingId}`
      const authGeneration = deps.authGeneration()
      const existingId = byFrame.get(frameOwner)
      const existing = existingId ? live.get(existingId) : undefined
      if (
        existing &&
        existing.ref.ownerKey === ownerKey &&
        existing.ref.tenantKey === tenantKey &&
        existing.ref.authGeneration === authGeneration &&
        existing.ref.contextRevision === contextRevision
      ) {
        return existing.ref
      }
      if (existing && (retired.size >= RETIRED_CAP || retiredCountFor(frameOwner) >= RETIRED_PER_FRAME_CAP)) {
        throw new Error(REFUSED_MESSAGE)
      }
      const sessionId = uuid()
      if (live.has(sessionId) || retired.has(sessionId) || revoked.has(sessionId)) {
        throw new Error(REFUSED_MESSAGE)
      }
      // Parse and freeze before any mutation: a parse throw leaves all state unchanged.
      const ref = Object.freeze(
        OwnerSessionRefSchema.parse({
          v: 1,
          ownerKey,
          tenantKey,
          authGeneration,
          sessionId,
          frameOwner,
          contextRevision,
          issuedAt: now()
        })
      )
      if (existing) {
        drop(existing)
        retired.set(existing.ref.sessionId, existing)
      }
      live.set(ref.sessionId, { ref, webContentsId })
      byFrame.set(frameOwner, ref.sessionId)
      return ref
    },
    current(frame) {
      const sessionId = byFrame.get(`${frame.processId}:${frame.routingId}`)
      const entry = sessionId ? live.get(sessionId) : undefined
      if (!entry) return null
      const ownerKey = currentOwnerKey()
      if (!ownerKey || entry.ref.ownerKey !== ownerKey) return null
      if (entry.ref.tenantKey !== currentTenantKey()) return null
      if (entry.ref.authGeneration !== deps.authGeneration()) return null
      return entry.ref
    },
    validate(ref, frame) {
      if (!OwnerSessionRefSchema.safeParse(ref).success) return { ok: false, reason: 'unknown' }
      const entry = live.get(ref.sessionId)
      if (!entry) return { ok: false, reason: revoked.has(ref.sessionId) ? 'revoked' : 'unknown' }
      if (!sameRef(entry.ref, ref)) return { ok: false, reason: 'unknown' }
      if (deps.authGeneration() !== ref.authGeneration) return { ok: false, reason: 'stale-auth' }
      const ownerKey = currentOwnerKey()
      if (!ownerKey || ownerKey !== ref.ownerKey) return { ok: false, reason: 'wrong-owner' }
      if (currentTenantKey() !== ref.tenantKey) return { ok: false, reason: 'wrong-owner' }
      if (`${frame.processId}:${frame.routingId}` !== ref.frameOwner) return { ok: false, reason: 'wrong-frame' }
      if (deps.currentContextRevision() !== ref.contextRevision) return { ok: false, reason: 'stale-context' }
      return { ok: true }
    },
    revokeAll(reason) {
      revokeMatching(() => true, reason)
    },
    revokeFrame(webContentsId, reason) {
      revokeMatching((entry) => entry.webContentsId === webContentsId, reason)
    },
    onRevoked(cb) {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    }
  }
}

export interface OwnerKeySaltIo {
  readFile(p: string): Promise<Buffer>
  writeFile(p: string, data: Buffer, opts: { mode: number; flush: boolean }): Promise<void>
  mkdir(p: string, opts: { recursive: true; mode: number }): Promise<unknown>
  rename(from: string, to: string): Promise<void>
  rm(p: string): Promise<void>
}

export interface OwnerKeySaltCrypto {
  wrap: boolean
  encrypt(plain: string): Buffer
  decrypt(buf: Buffer): string
}

const unwrapSalt = (stored: Buffer, crypto: OwnerKeySaltCrypto): Buffer =>
  crypto.wrap && stored.length !== SALT_BYTES ? Buffer.from(crypto.decrypt(stored), 'base64') : Buffer.from(stored)

/**
 * Stores the salt, wrapped where this build wraps it. The new file is read back beside the old one and takes its place
 * only when it gives the same salt and is on the disk itself, not in a cache that a power cut empties: everything a
 * person has here is stored under a key made from it.
 */
async function storeOwnerKeySalt(
  path: string,
  salt: Buffer,
  payload: Buffer,
  io: OwnerKeySaltIo,
  crypto: OwnerKeySaltCrypto,
  random: (n: number) => Buffer
): Promise<void> {
  const tmp = `${path}.tmp-${random(8).toString('hex')}`
  try {
    await io.writeFile(tmp, payload, { mode: 0o600, flush: true })
    if (!unwrapSalt(await io.readFile(tmp), crypto).equals(salt)) throw new Error('owner-key salt: read back differs')
    await io.rename(tmp, path)
  } catch (error) {
    await io.rm(tmp).catch(() => undefined)
    throw error
  }
}

/**
 * Loads (or creates) the per-install owner-key salt. A salt stored as it is (by an older build, or while the key store
 * gave no answer) is read in every build and wrapped from then on. An existing non-empty file that cannot be decoded
 * fails closed: null is returned and the file is never overwritten or deleted.
 */
export async function loadOwnerKeySalt(
  path: string,
  io: OwnerKeySaltIo,
  crypto: OwnerKeySaltCrypto,
  random: (n: number) => Buffer = randomBytes
): Promise<Buffer | null> {
  let existing: Buffer | null = null
  try {
    existing = await io.readFile(path)
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== 'ENOENT') return null
  }
  if (existing && existing.length > 0) {
    let salt: Buffer
    try {
      salt = unwrapSalt(existing, crypto)
    } catch {
      return null
    }
    if (salt.length !== SALT_BYTES) return null
    if (crypto.wrap && existing.length === SALT_BYTES) {
      try {
        await storeOwnerKeySalt(path, salt, crypto.encrypt(salt.toString('base64')), io, crypto, random)
      } catch {
        // The stored salt is still in its place and in use; the next start tries again.
      }
    }
    return salt
  }
  const salt = random(SALT_BYTES)
  let payload = salt
  if (crypto.wrap) {
    try {
      payload = crypto.encrypt(salt.toString('base64'))
    } catch {
      // Without an answer from the key store the salt is stored as it is, and wrapped at a later start.
    }
  }
  try {
    await io.mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await storeOwnerKeySalt(path, salt, payload, io, crypto, random)
    return salt
  } catch {
    return null
  }
}

/** Marks a salt under the app's master key, like the other files that key seals. */
const MASTER_KEY_MARK = Buffer.from('ATKAES1\n')
/** How safeStorage starts everything it seals on a Mac: the form Métis 2.21 left the salt in. */
const SAFE_STORAGE_MARK = Buffer.from('v10')

/**
 * What seals the salt. On a Mac it is the app's master key, never safeStorage: to the login Keychain an update of a
 * build without a Developer ID is another program, so safeStorage makes macOS ask for the login password at every
 * update, and the app stands still until the person answers.
 */
function ownerKeySaltCrypto(): OwnerKeySaltCrypto {
  if (isMacKeychainKeyMode()) {
    return {
      wrap: true,
      encrypt: (plain) => Buffer.concat([MASTER_KEY_MARK, encryptSecret(plain)]),
      decrypt: (buf) => {
        if (!buf.subarray(0, MASTER_KEY_MARK.length).equals(MASTER_KEY_MARK))
          throw new Error('owner-key salt: not ours')
        return decryptSecret(buf.subarray(MASTER_KEY_MARK.length))
      }
    }
  }
  return {
    wrap:
      app.isPackaged &&
      process.platform !== 'darwin' &&
      process.env.ASKTOTO_LOCAL_KEYSTORE !== '1' &&
      safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (buf) => safeStorage.decryptString(buf)
  }
}

let openEarlierSalt: ((confirm: () => Promise<boolean>) => Promise<EarlierOwnerKey>) | null = null
let holdSalt: (() => Promise<(recoveryFolder: string) => Promise<void>>) | null = null
export type EarlierOwnerKey = 'none' | 'later' | 'opened' | 'refused'

/**
 * Opens a salt that Métis 2.21 sealed with safeStorage on a Mac, with the person's yes, and seals it with the master
 * key: macOS asks for the login password this once. Not part of the start, which must never wait for an answer.
 */
export const openEarlierOwnerKey = (confirm: () => Promise<boolean>): Promise<EarlierOwnerKey> =>
  openEarlierSalt ? openEarlierSalt(confirm) : Promise.resolve('none')

/**
 * Runs the archive step of the profile recovery, which takes the key of the profile away. A salt that can be opened
 * stays: it is stored as it is before that step and sealed with the new key after it. One that cannot be opened (the
 * login keychain was reset, for example) goes into the recovery folder with the rest and a new one is made. Left behind
 * under a key that is gone, it would keep chats, memory and personal settings locked for good.
 */
export async function keepOwnerKeySalt<T extends { backupDir: string }>(archive: () => Promise<T>): Promise<T> {
  const storeAgain = await holdSalt?.()
  const archived = await archive()
  await storeAgain?.(archived.backupDir)
  return archived
}

/**
 * The documented no-SSO pass-through (unpackaged dev, managed-config allowNoSso, ASKTOTO_ALLOW_NO_SSO=1 on a harness launch) has no
 * account to sign in with. It is a single-user install, so the one local owner stands in for the signed-in identity.
 * It never applies when SSO is configured or enforced: `enforced` already folds in a packaged build with no config
 * and no allowNoSso, an org requireAuth override and the sticky-configured flag, exactly as requireAuth() does.
 */
const LOCAL_OWNER_IDENTITY = 'local-single-user'
const LOCAL_OWNER_TENANT = 'local-single-user-tenant'
function passThroughActive(status: { signedIn: boolean; configured: boolean; enforced?: boolean }): boolean {
  return !status.signedIn && !status.configured && status.enforced === false
}

/** The only Electron-touching factory. The salt loads once in the background; mint is null until it resolves. */
export function createMainOwnerSessionAuthority(currentContextRevision: () => number): OwnerSessionAuthority {
  let salt: Buffer | null = null
  const path = join(app.getPath('userData'), 'identity', 'owner-key-salt.v1')
  const crypto = ownerKeySaltCrypto()
  const io: OwnerKeySaltIo = { readFile: (p) => readFile(p), writeFile, mkdir, rename, rm: (p) => rm(p) }
  const loaded = loadOwnerKeySalt(path, io, crypto).then(
    (found) => {
      salt = found
    },
    () => undefined
  )
  openEarlierSalt = async (confirm) => {
    await loaded
    if (salt || !isMacKeychainKeyMode()) return 'none'
    const sealed = await io.readFile(path).catch(() => null)
    if (!sealed?.subarray(0, SAFE_STORAGE_MARK.length).equals(SAFE_STORAGE_MARK)) return 'none'
    if (!(await confirm())) return 'later'
    // A profile recovery while the question was open has put that file away and made a new salt.
    if (salt) return 'none'
    try {
      const opened = Buffer.from((await safeStorage.decryptStringAsync(sealed)).result, 'base64')
      if (opened.length !== SALT_BYTES) return 'refused'
      salt = opened
      await storeOwnerKeySalt(path, opened, crypto.encrypt(opened.toString('base64')), io, crypto, randomBytes)
      return 'opened'
    } catch {
      return salt ? 'opened' : 'refused'
    }
  }
  holdSalt = async () => {
    await loaded
    salt ??= await loadOwnerKeySalt(path, io, crypto) // the key store may have been silent at the start only
    const sealed = await io.readFile(path).catch(() => null)
    const underMasterKey = isMacKeychainKeyMode()
    if (salt && underMasterKey) await storeOwnerKeySalt(path, salt, salt, io, crypto, randomBytes)
    return async (recoveryFolder) => {
      const aside = join(recoveryFolder, basename(path))
      if (!salt) await io.rename(path, aside).catch(() => undefined)
      else if (sealed && underMasterKey) {
        await io.writeFile(aside, sealed, { mode: 0o600, flush: true }).catch(() => undefined)
      }
      salt = (await loadOwnerKeySalt(path, io, crypto)) ?? salt
    }
  }
  return createOwnerSessionAuthority({
    identityId: () => {
      const status = authStatus()
      const email = status.signedIn && typeof status.email === 'string' ? status.email.trim().toLowerCase() : ''
      if (email.length > 0) return email
      return passThroughActive(status) ? LOCAL_OWNER_IDENTITY : null
    },
    tenantId: () => {
      const status = authStatus()
      if (status.signedIn) return authTenantId()
      return passThroughActive(status) ? LOCAL_OWNER_TENANT : null
    },
    authGeneration: () => authSessionGeneration(),
    currentContextRevision,
    salt: () => salt,
    webContentsIdOf: (frame) => {
      try {
        return webContents.fromFrame(frame as Electron.WebFrameMain)?.id ?? null
      } catch {
        return null
      }
    }
  })
}
