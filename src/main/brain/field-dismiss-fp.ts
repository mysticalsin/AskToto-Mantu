import { createHmac } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import { provenantValueKey } from '@shared/provenance-dismiss'
import { ensureSuppressionSalt, suppressionListUnreadable, suppressionSalt } from './forget-suppress'

/** Maps a provenant value to its salted fingerprint, or '' while no salt exists (then nothing can be dismissed yet).
 *  `blocked()` is true while the suppression list exists but cannot be read: the state must then not be re-derived. */
export type DismissFp = ((value: unknown) => string) & { blocked: () => boolean }

const fingerprintWith = (salt: () => string | null, blocked: () => boolean): DismissFp =>
  Object.assign(
    (value: unknown): string => {
      const key = salt()
      return key ? `fp1:${createHmac('sha256', key).update(provenantValueKey(value)).digest('hex').slice(0, 24)}` : ''
    },
    { blocked }
  )

/** The fingerprint function for reads and merges: the erasure suppression list's salt, read lazily.
 *  Whether the list is unreadable is settled once here, so later `blocked()` checks stay synchronous. */
export async function dismissFingerprinter(s: Settings): Promise<DismissFp> {
  const unreadable = await suppressionListUnreadable(s)
  let salt: string | null | undefined
  return fingerprintWith(
    () => (salt === undefined ? (salt = suppressionSalt(s)) : salt),
    () => unreadable
  )
}

/** The same, for a write: creates the salt first when nothing has made it yet. */
export async function ensureDismissFingerprinter(s: Settings): Promise<DismissFp> {
  const salt = await ensureSuppressionSalt(s)
  return fingerprintWith(
    () => salt,
    () => false
  )
}
