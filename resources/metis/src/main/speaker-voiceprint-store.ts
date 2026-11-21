/**
 * Sealed voiceprint store (userData/voiceprints.bin). A file that cannot be decrypted or parsed is copied
 * to voiceprints.bin.corrupt and is never replaced. A save that throws leaves the previous bytes in place
 * and reports failure, including when the disk is full.
 */
import { readFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeSyncedExclusive } from './infra/storage/durable-replace'

export const VOICEPRINT_FILE = 'voiceprints.bin'
export const VOICEPRINT_QUARANTINE = 'voiceprints.bin.corrupt'
export const OPERATOR_PROFILE_NAME = '__operator__'
export const LEGACY_OPERATOR_ID = 'legacy-operator'
const LEGACY_OPERATOR_LABEL = 'Your own voice (earlier version)'

export interface StoredPrint {
  centroid: number[]
  samples: number
  modelSha: string
  dim: number
}
export interface LegacyPrint extends StoredPrint {
  id: string
  label: string
  decision: 'pending' | 'keep'
}
export interface VoiceprintStoreV2 {
  version: 2
  owner: StoredPrint | null
  legacy: LegacyPrint[]
}

export interface VoiceprintStoreDeps {
  path(): string
  seal: { encrypt: (text: string) => Buffer; decrypt: (buf: Buffer) => string }
  modelSha(): Promise<string | null>
  audit(event: 'voiceprint.migration' | 'voiceprint.owner', data: Record<string, string | number>): void
  warn?(message: string, error: unknown): void
}

export interface VoiceprintStore {
  load(): VoiceprintStoreV2
  setOwner(print: StoredPrint | null): void
  decideLegacy(id: string, decision: 'keep' | 'delete'): boolean
  forgetAll(): void
  invalidate(): void
  ready(): Promise<void>
}

interface EarlierProfile {
  name: string
  centroid: number[]
  samples: number
}

const emptyStore = (): VoiceprintStoreV2 => ({ version: 2, owner: null, legacy: [] })

const isPrint = (p: unknown): p is StoredPrint => {
  const v = p as Partial<StoredPrint> | null
  return !!v && Array.isArray(v.centroid) && typeof v.samples === 'number' && typeof v.modelSha === 'string' && typeof v.dim === 'number'
}

function parseStored(text: string): VoiceprintStoreV2 | EarlierProfile[] {
  const parsed = JSON.parse(text) as { version?: number; profiles?: EarlierProfile[]; owner?: unknown; legacy?: unknown }
  if (parsed.version === 2) {
    const legacy = Array.isArray(parsed.legacy) ? parsed.legacy : []
    return {
      version: 2,
      owner: isPrint(parsed.owner) ? parsed.owner : null,
      legacy: legacy.filter(
        (p): p is LegacyPrint => isPrint(p) && typeof (p as LegacyPrint).id === 'string' && typeof (p as LegacyPrint).label === 'string'
      )
    }
  }
  return Array.isArray(parsed.profiles)
    ? parsed.profiles.filter((p) => typeof p.name === 'string' && Array.isArray(p.centroid))
    : []
}

export function createVoiceprintStore(deps: VoiceprintStoreDeps): VoiceprintStore {
  const sealedPath = (): string => join(dirname(deps.path()), VOICEPRINT_FILE)
  let stamp: string | null | undefined
  const stampReady = deps.modelSha().then(
    (sha) => void (stamp = sha),
    () => void (stamp = null)
  )
  const readBytes = (path: string): Buffer | null => {
    try {
      return readFileSync(path)
    } catch {
      return null
    }
  }
  const removeFile = (path: string): void => {
    try {
      unlinkSync(path)
    } catch {
      /* absent */
    }
  }
  const quarantine = (path: string, bytes: Buffer): void => {
    try {
      writeSyncedExclusive(`${path}.corrupt`, bytes)
    } catch {
      /* the unreadable file stays */
    }
  }
  const writeSealed = (data: VoiceprintStoreV2): void => {
    writeSyncedExclusive(sealedPath(), deps.seal.encrypt(JSON.stringify(data)))
  }
  const migrated = (profiles: readonly EarlierProfile[], modelSha: string): VoiceprintStoreV2 => ({
    version: 2,
    owner: null,
    legacy: profiles.map((p, i) => {
      const operator = p.name === OPERATOR_PROFILE_NAME
      return {
        id: operator ? LEGACY_OPERATOR_ID : `legacy-${i + 1}`,
        label: operator ? LEGACY_OPERATOR_LABEL : p.name,
        decision: 'pending',
        centroid: p.centroid,
        samples: p.samples,
        modelSha,
        dim: p.centroid.length
      }
    })
  })

  let cache: VoiceprintStoreV2 | null = null
  let unreadable = false
  const load = (): VoiceprintStoreV2 => {
    if (unreadable) return emptyStore()
    if (cache) return cache
    const sealedBytes = readBytes(sealedPath())
    const clearBytes = sealedBytes ? null : readBytes(deps.path())
    if (sealedBytes) removeFile(deps.path())
    let stored: VoiceprintStoreV2 | EarlierProfile[]
    try {
      if (sealedBytes) stored = parseStored(deps.seal.decrypt(sealedBytes))
      else if (clearBytes) stored = parseStored(clearBytes.toString('utf8'))
      else return (cache = emptyStore())
    } catch {
      if (sealedBytes) quarantine(sealedPath(), sealedBytes)
      else if (clearBytes) quarantine(deps.path(), clearBytes)
      unreadable = true
      return emptyStore()
    }
    if (!Array.isArray(stored)) return (cache = stored)
    if (stamp === undefined) return migrated(stored, '')
    const data = migrated(stored, stamp ?? '')
    try {
      writeSealed(data)
      const back = readBytes(sealedPath())
      const check = back ? parseStored(deps.seal.decrypt(back)) : null
      if (!check || Array.isArray(check) || check.legacy.length !== data.legacy.length) throw new Error('sealed copy does not match')
      removeFile(deps.path())
      deps.audit('voiceprint.migration', { decision: 'pending', count: data.legacy.length })
    } catch (e) {
      deps.warn?.('voiceprint migration deferred', e)
    }
    return (cache = data)
  }
  const save = (data: VoiceprintStoreV2): boolean => {
    if (unreadable) return false
    try {
      writeSealed(data)
      cache = data
      return true
    } catch (e) {
      deps.warn?.('voiceprint save failed', e)
      return false
    }
  }

  return {
    load,
    setOwner: (print) => {
      const data = load()
      if (unreadable) return
      const had = data.owner !== null
      const next = { ...data, owner: print }
      if (!save(next)) return
      if (print) deps.audit('voiceprint.owner', { action: 'learned' })
      else if (had) deps.audit('voiceprint.owner', { action: 'deleted' })
    },
    decideLegacy: (id, decision) => {
      const data = load()
      if (unreadable) return false
      const index = data.legacy.findIndex((p) => p.id === id)
      if (index < 0) return false
      const next: VoiceprintStoreV2 = {
        ...data,
        legacy: data.legacy.map((p, i) => (i === index ? { ...p } : p))
      }
      if (decision === 'keep') next.legacy[index] = { ...next.legacy[index], decision: 'keep' }
      else next.legacy.splice(index, 1)
      if (!save(next)) return false
      deps.audit('voiceprint.migration', { decision, id })
      return true
    },
    forgetAll: () => {
      const data = load()
      if (unreadable) return
      const had = data.owner !== null
      if (save({ version: 2, owner: null, legacy: [] }) && had) deps.audit('voiceprint.owner', { action: 'deleted' })
    },
    invalidate: () => {
      cache = null
      unreadable = false
    },
    ready: async () => {
      await stampReady
      cache = null
      unreadable = false
      load()
    }
  }
}
