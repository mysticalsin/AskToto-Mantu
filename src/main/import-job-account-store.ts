/**
 * Import checkpoints by account: the owner of the existing data keeps the original folder, every other account has a
 * sibling folder of its own. A job carries the mark of the account that started it, so a job still in flight after a
 * change of account is written back to that account's folder, never into the new one.
 */
import { app } from 'electron'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { EncryptedImportJobStore } from './import-job-store'
import type { ImportHoldInventory, ImportJob, ImportJobStore } from './import-job-types'
import { currentMark } from './memory-partition/item-owner'

export class AccountImportJobStore implements ImportJobStore {
  private readonly stores = new Map<string, EncryptedImportJobStore>()
  private readonly markOfJob = new Map<string, string>()
  /** Accounts whose checkpoints this process already wrote or put on hold. */
  private readonly inventoried = new Set<string>()

  constructor(
    private readonly getSettings: () => Settings,
    private readonly root = join(app.getPath('userData'), 'import-jobs')
  ) {}

  private storeFor(mark: string): EncryptedImportJobStore {
    let store = this.stores.get(mark)
    if (!store) this.stores.set(mark, (store = new EncryptedImportJobStore(this.getSettings, this.root + mark)))
    return store
  }

  private storeOfJob(jobId: string): EncryptedImportJobStore {
    return this.storeFor(this.markOfJob.get(jobId) ?? currentMark())
  }

  save(job: ImportJob, beforeReplace?: () => void): Promise<void> {
    const mark = job.accountMark ?? ''
    this.markOfJob.set(job.jobId, mark)
    this.inventoried.add(mark)
    return this.storeFor(mark).save(job, beforeReplace)
  }

  list(): Promise<ImportJob[]> {
    return this.storeFor(currentMark()).list()
  }

  markExistingJobsHeld(reason?: 'policy' | 'restart'): Promise<ImportHoldInventory> {
    const mark = currentMark()
    this.inventoried.add(mark)
    return this.storeFor(mark).markExistingJobsHeld(reason)
  }

  /** An account first seen after launch gets the launch inventory then, so its earlier imports can be resumed. */
  listHeldJobIds(): Promise<ImportHoldInventory> {
    const mark = currentMark()
    if (!this.inventoried.has(mark)) return this.markExistingJobsHeld('restart')
    return this.storeFor(mark).listHeldJobIds()
  }

  /** Only ever the open account's checkpoint: a job id of another account finds nothing here. */
  loadHeld(jobId: string, explicitResume = false): Promise<ImportJob | undefined> {
    return this.storeFor(currentMark()).loadHeld(jobId, explicitResume)
  }

  markHeld(jobId: string): Promise<boolean> {
    return this.storeOfJob(jobId).markHeld(jobId)
  }

  clearHold(jobId: string): Promise<void> {
    return this.storeOfJob(jobId).clearHold(jobId)
  }

  remove(jobId: string): Promise<void> {
    return this.storeOfJob(jobId).remove(jobId)
  }
}
