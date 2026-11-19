import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
import type { BriefCachePort } from './brief-service'

export interface BriefCacheStoreDeps {
  io: {
    read(partitionId: string): Promise<Buffer | null>
    write(partitionId: string, data: Buffer): Promise<void>
  }
  seal(plain: string): Buffer
  open(sealed: Buffer): string
  scope(): SealedScope | null
  now?(): number
}

/** Seam: saves nothing yet. */
export function createBriefCacheStore(_deps: BriefCacheStoreDeps): BriefCachePort {
  return { get: async () => null, put: async () => undefined }
}

/** Seam: saves nothing yet. */
export function createBriefCache(
  _userDataDir: string,
  _ownerSession: { currentOwnerKey(): string | null; currentTenantKey(): string | null },
  _codec: { seal(plain: string): Buffer; open(sealed: Buffer): string },
  _partition?: () => string | null
): BriefCachePort {
  return { get: async () => null, put: async () => undefined }
}
