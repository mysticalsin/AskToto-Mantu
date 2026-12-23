import { app, webContents } from 'electron'
import { IPC } from '@shared/ipc'
import { authSessionGeneration, authStatus, requireAuth, sessionTenant } from '../auth'
import { ownerRecordStore } from '../credential-account-switch'
import { purgeDecryptedTemps } from '../decrypted-temps'
import { clearHistoryReadCache } from '../history-read'
import { resetDustConversation } from '../llm/dust'
import { auditLog } from '../logger'
import { bootMemoryPartitions, type MemoryPartitionBootDeps } from '../memory-partition/boot'
import type { MemoryPartitions } from '../memory-partition/memory-partitions'
import { fileLedgerIo } from '../memory-partition/partition-ledger'

/** Main's wiring. Called from `createOwnerSessionWiring`, before any window or IPC handler exists. */
export function bootMainMemoryPartitions(ownerSession: MemoryPartitionBootDeps['ownerSession']): MemoryPartitions {
  const userData = app.getPath('userData')
  const remembered = ownerRecordStore(userData)
  const partitions = bootMemoryPartitions({
    ownerSession,
    authGeneration: authSessionGeneration,
    settleIdentity: () => sessionTenant.settle(),
    signedIn: () => authStatus().signedIn,
    unsignedAllowed: () => requireAuth(),
    ledger: fileLedgerIo(userData),
    legacyOwnerHint: () => remembered.read(),
    audit: (event, detail) => auditLog(event, detail),
    onPartitionChange: () => {
      // The follow-up conversation and the decrypted History text belong to the owner they were built for.
      // The renderer's past meeting, ask answer, and coach feed are not those caches.
      resetDustConversation()
      clearHistoryReadCache()
      publishMemoryPartitionChanged()
      void purgeDecryptedTemps()
    }
  })
  void partitions.activate() // a restored session resolves its partition before the first read
  return partitions
}

/** Tell each live page the owner changed. A frame that closes mid-send is skipped. */
export function publishMemoryPartitionChanged(): void {
  let frames: Electron.WebContents[] = []
  try {
    frames = webContents.getAllWebContents()
  } catch {
    return
  }
  for (const frame of frames) {
    if (frame.isDestroyed()) continue
    try {
      frame.send(IPC.memoryPartitionChanged)
      frame.send(IPC.settingsChanged) // personal settings belong to the partition (account-settings.ts)
    } catch {
      // the frame closed after getAllWebContents listed it
    }
  }
}
