/**
 * Shared admin-bearer gate. A valid session cookie is accepted before the lockout
 * counter, matching requireAdmin. Otherwise the same per-IP lockout covers
 * requireAdmin, POST /admin/session, and GET /admin/session (VS-1).
 */

const ADMIN_LOCKOUT_WINDOW_MS = 15 * 60_000
const ADMIN_LOCKOUT_MAX = 10

export function makeAdminLockout() {
  const buckets = new Map()

  function bucketFor(ip, now) {
    const bucket = buckets.get(ip)
    if (!bucket || now - bucket.start >= ADMIN_LOCKOUT_WINDOW_MS) return null
    return bucket
  }

  return {
    isLocked(ip) {
      const now = Date.now()
      const bucket = bucketFor(ip, now)
      return !!bucket && bucket.count >= ADMIN_LOCKOUT_MAX
    },
    recordFailure(ip) {
      const now = Date.now()
      let bucket = bucketFor(ip, now)
      if (!bucket) {
        bucket = { start: now, count: 0 }
        buckets.set(ip, bucket)
      }
      bucket.count += 1
      if (buckets.size > 10_000) {
        for (const [key, value] of buckets) if (now - value.start >= ADMIN_LOCKOUT_WINDOW_MS) buckets.delete(key)
      }
    },
    recordSuccess(ip) {
      buckets.delete(ip)
    }
  }
}

/**
 * Returns `{ ok: true }` when the caller may proceed. Otherwise the caller writes
 * `status` and `body`. `log` is `admin_lockout` or `admin_auth_failed`.
 * `validSession` short-circuits before the lockout so an already-issued cookie
 * keeps working, matching requireAdmin.
 */
export function decideAdminAccess({ validSession, tokenConfigured, disabledBody, ip, lockout, tokenOk }) {
  if (!tokenConfigured) return { ok: false, status: 503, body: disabledBody }
  if (validSession) return { ok: true }
  if (lockout.isLocked(ip)) {
    return { ok: false, status: 429, body: { ok: false, error: 'too_many_attempts' }, log: 'admin_lockout' }
  }
  if (!tokenOk) {
    lockout.recordFailure(ip)
    return { ok: false, status: 401, body: { ok: false, error: 'unauthorized' }, log: 'admin_auth_failed' }
  }
  lockout.recordSuccess(ip)
  return { ok: true }
}
