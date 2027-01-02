import { app, webContents } from 'electron'
import { IPC } from '@shared/ipc'
import { authSessionGeneration, authStatus, requireAuth, sessionTenant } from '../auth'
import { ownerRecordStore } from '../credential-account-switch'
import { purgeDecryptedTemps } from '../decrypted-temps'
import { clearHistoryReadCache, currentMeetingsFolder } from '../history-read'
import { resetDustConversation } from '../llm/dust'
import { resetVoiceprintCaches } from '../speaker-id-cache'
import { auditLog } from '../logger'
import { bootMemoryPartitions, type MemoryPartitionBootDeps } from '../memory-partition/boot'
import { openFirstAccountRecord } from '../memory-partition/first-account-record'
import { accountTag, configureItemOwner, openAccountTag } from '../memory-partition/item-owner'
import type { MainMemoryPartitions, MemoryPartitions } from '../memory-partition/memory-partitions'
import { fileLedgerIo } from '../memory-partition/partition-ledger'

let booted: MainMemoryPartitions | null = null

/** For the profile recovery: whoever signs in next is compared with the ledger that is there then. */
export const forgetPartitionLedger = async (): Promise<void> => booted?.forget()

/** Main's wiring. Called from `createOwnerSessionWiring`, before any window or IPC handler exists. */
export function bootMainMemoryPartitions(ownerSession: MemoryPartitionBootDeps['ownerSession']): MemoryPartitions {
  const userData = app.getPath('userData')
  const remembered = ownerRecordStore(userData)
  // Asked for every saved file name, so the tag is derived once per sign-in generation.
  let signedIn: { generation: number; tag: string | null } | null = null
  configureItemOwner(() => {
    const generation = authSessionGeneration()
    if (signedIn?.generation !== generation) {
      const { email } = authStatus()
      signedIn = { generation, tag: email ? accountTag(email) : null }
    }
    return signedIn.tag
  })
  const partitions = bootMemoryPartitions({
    ownerSession,
    authGeneration: authSessionGeneration,
    settleIdentity: () => sessionTenant.settle(),
    signedIn: () => authStatus().signedIn,
    unsignedAllowed: () => requireAuth(),
    ledger: fileLedgerIo(userData),
    firstAccount: (role) => openFirstAccountRecord(currentMeetingsFolder(), openAccountTag(), role),
    legacyOwnerHint: () => remembered.read(),
    audit: (event, detail) => auditLog(event, detail),
    onPartitionChange: () => {
      // The follow-up conversation and the decrypted History text belong to the owner they were built for.
      // The renderer's past meeting, ask answer, and coach feed are not those caches.
      resetDustConversation()
      clearHistoryReadCache()
      resetVoiceprintCaches() // the kept voice is the account's own
      publishMemoryPartitionChanged()
      void purgeDecryptedTemps()
    }
  })
  booted = partitions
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
