import { createHmac } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import { provenantValueKey } from '@shared/provenance-dismiss'
import { ensureSuppressionSalt, suppressionSalt } from './forget-suppress'

/** Maps a provenant value to its salted fingerprint, or '' while no salt exists (then nothing can be dismissed yet). */
export type DismissFp = (value: unknown) => string

const fingerprintWith =
  (salt: () => string | null): DismissFp =>
  (value) => {
    const key = salt()
    return key ? `fp1:${createHmac('sha256', key).update(provenantValueKey(value)).digest('hex').slice(0, 24)}` : ''
  }

/** The fingerprint function for reads and merges: the erasure suppression list's salt, read lazily. */
export function dismissFingerprinter(s: Settings): DismissFp {
  let salt: string | null | undefined
  return fingerprintWith(() => (salt === undefined ? (salt = suppressionSalt(s)) : salt))
}

/** The same, for a write: creates the salt first when nothing has made it yet. */
export async function ensureDismissFingerprinter(s: Settings): Promise<DismissFp> {
  const salt = await ensureSuppressionSalt(s)
  return fingerprintWith(() => salt)
}
