import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import { auditLog } from '../logger'
import { forgetPerson } from '../brain/forget-person'
import { brainDir } from '../brain/brain-root'
import { holdingOkfRuns, okfLeftBehind, OKF_DIR_NAME, purgeOkfMirror } from '../brain/okf-mirror'
import { appendPersonErasureReceipt, erasePerson, personErasureReceiptLogFile } from '../features/data-rights'

/** The production eraser behind the forget-a-person channel: the brain erasure plus the data-rights receipt. */
export function forgetPersonWithReceipt(s: Settings, id: string): ReturnType<typeof forgetPerson> {
  const file = personErasureReceiptLogFile(app.getPath('userData'))
  return erasePerson(
    {
      // The organizer is held off until the whole erasure ends, and a page it could not remove is reported.
      forget: holdingOkfRuns(async (personId: string) => {
        const r = await forgetPerson(s, personId)
        if (!r.ok) return r
        // Already gone, yet an earlier run may have left pages behind: remove them now.
        if (!r.found) await purgeOkfMirror(brainDir(s)).catch(() => undefined)
        if (okfLeftBehind(brainDir(s)) === 0) return r
        if (r.found) return { ...r, complete: false }
        const folder = join(brainDir(s), OKF_DIR_NAME)
        return { ok: false, error: `A file in ${folder} is locked and could not be removed. Close it and try again.` }
      }),
      appendReceipt: (receipt) => appendPersonErasureReceipt(file, receipt),
      // Content-free: the receipt outcome, a short id hash and counts. A failed receipt write is visible in the audit log.
      audit: (detail) => auditLog('brain.person_forgotten', detail),
      now: () => Date.now(),
      newId: () => randomBytes(16).toString('hex')
    },
    id
  )
}
