import { randomBytes } from 'node:crypto'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import { auditLog } from '../logger'
import { forgetPerson } from '../brain/forget-person'
import { appendPersonErasureReceipt, erasePerson, personErasureReceiptLogFile } from '../features/data-rights'

/** The production eraser behind the forget-a-person channel: the brain erasure plus the data-rights receipt. */
export function forgetPersonWithReceipt(s: Settings, id: string): ReturnType<typeof forgetPerson> {
  const file = personErasureReceiptLogFile(app.getPath('userData'))
  return erasePerson(
    {
      forget: (personId) => forgetPerson(s, personId),
      appendReceipt: (receipt) => appendPersonErasureReceipt(file, receipt),
      // Content-free: the receipt outcome, a short id hash and counts. A failed receipt write is visible in the audit log.
      audit: (detail) => auditLog('brain.person_forgotten', detail),
      now: () => Date.now(),
      newId: () => randomBytes(16).toString('hex')
    },
    id
  )
}
