/**
 * Local install identity: UUID, first-seen timestamp, sequential member number.
 * Member number is assigned only by the reserved register-install API.
 * Never invent a number. Never rewrite installedAt.
 */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'

const IdentityFileSchema = z.object({
  installId: z.string().uuid(),
  installedAt: z.string().min(1),
  memberNumber: z.number().int().positive().nullable(),
  memberNumberAssignedAt: z.string().nullable()
})
export type InstallIdentity = z.infer<typeof IdentityFileSchema>

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function identityPath(userData?: string): string {
  return join(userData ?? app.getPath('userData'), 'identity.json')
}

function emptyIdentity(): InstallIdentity {
  return {
    installId: randomUUID(),
    installedAt: new Date().toISOString(),
    memberNumber: null,
    memberNumberAssignedAt: null
  }
}

function persist(path: string, data: InstallIdentity): void {
  const dir = dirname(path)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

export function readInstallIdentity(userData?: string): InstallIdentity {
  const path = identityPath(userData)
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
    const parsed = IdentityFileSchema.safeParse(raw)
    if (parsed.success) return parsed.data
  } catch {
    /* missing or corrupt */
  }
  const created = emptyIdentity()
  try {
    persist(path, created)
  } catch {
    /* unwritable userData — still return a stable-for-this-process identity */
  }
  return created
}

/**
 * W0-HERMETIC round 1 — a non-writing counterpart to `readInstallIdentity`, for call sites that must
 * never persist as a side effect of what is conceptually a READ (`brain/store.ts`'s
 * `quarantineUnusableIndex`, reached from `readIndex`). `readInstallIdentity` mints and PERSISTS a fresh
 * identity the first time it finds none — correct for its own callers, wrong for a read path that only
 * wants to know "do I already have a stamped identity," and if userData can never be written it hands
 * back a brand-new `randomUUID()` on EVERY call, which a caller comparing against a previously-stamped
 * value would never match twice in a row.
 *
 * Returns `null` when no identity has been persisted for this device yet — which a caller comparing
 * against a recorded owner should read as "this device cannot be that owner" (it has never stamped
 * anything), not as a reason to mint one. Never writes `identity.json`.
 */
export function peekInstallId(userData?: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(identityPath(userData), 'utf8')) as unknown
    const parsed = IdentityFileSchema.safeParse(raw)
    return parsed.success ? parsed.data.installId : null
  } catch {
    return null // missing, or corrupt — either way, nothing persisted to report
  }
}

/**
 * Persist a first-seen identity. `installedAt` and `installId` from disk always win.
 * A real member number (positive int) is cached once and never replaced by null.
 * A fake / pending write cannot overwrite an assigned number.
 */
export function writeInstallIdentity(patch: Partial<InstallIdentity>, userData?: string): InstallIdentity {
  const path = identityPath(userData)
  const current = readInstallIdentity(userData)
  const next: InstallIdentity = {
    installId: current.installId,
    installedAt: current.installedAt,
    memberNumber: current.memberNumber,
    memberNumberAssignedAt: current.memberNumberAssignedAt
  }
  if (current.memberNumber == null && typeof patch.memberNumber === 'number' && patch.memberNumber > 0) {
    next.memberNumber = Math.floor(patch.memberNumber)
    next.memberNumberAssignedAt = patch.memberNumberAssignedAt ?? new Date().toISOString()
  }
  try {
    persist(path, next)
  } catch {
    /* best-effort */
  }
  return next
}

export function assignMemberNumber(n: number, userData?: string): InstallIdentity {
  if (!Number.isInteger(n) || n <= 0) return readInstallIdentity(userData)
  return writeInstallIdentity({ memberNumber: n, memberNumberAssignedAt: new Date().toISOString() }, userData)
}

export function formatInstalledLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Installed'
  return `Installed ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

export function memberNumberLabel(n: number | null): string {
  return n == null ? 'pending' : String(n)
}
