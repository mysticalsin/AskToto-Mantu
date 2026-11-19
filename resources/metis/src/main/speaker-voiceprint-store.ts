/**
 * The sealed voiceprint store (userData/voiceprints.bin), version 2: at most one print of the owner, and the voices
 * kept from earlier versions as per-person legacy entries. Nobody else is ever added.
 *
 * Every print carries the stamp of the voice model that made it (speaker-model-stamp.ts) and its vector length, and is
 * usable only while both match. A store of an earlier version (the sealed list of version 1, or the clear
 * voiceprints.json before that) is moved here once: each profile becomes a legacy entry with decision `pending`,
 * stamped with the model stamp of that moment, and the file is rewritten atomically. If sealing or the read-back
 * check fails the earlier file stays, so no voice is ever lost. Plaintext is never written.
 */
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Reserved name of the operator's own echo-defense profile in a store of an earlier version. */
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
  /** The earlier clear-JSON store. The sealed store sits beside it as voiceprints.bin. */
  path(): string
  seal: { encrypt: (text: string) => Buffer; decrypt: (buf: Buffer) => string }
  /** The stamp of the installed voice model, null when there is none. */
  modelSha(): Promise<string | null>
  /** Ids, decisions and counts only: never a label or a vector. */
  audit(event: 'voiceprint.migration' | 'voiceprint.owner', data: Record<string, string | number>): void
  warn?(message: string, error: unknown): void
}

export interface VoiceprintStore {
  load(): VoiceprintStoreV2
  setOwner(print: StoredPrint | null): void
  /** Keep or delete one legacy voice. False for an unknown id. */
  decideLegacy(id: string, decision: 'keep' | 'delete'): boolean
  /** Remove the owner's print and every legacy voice. */
  forgetAll(): void
  /** Forget the in-memory copy so the next read comes from disk (an erasure removed the file). */
  invalidate(): void
  /** Resolves once the model stamp is known and an earlier store has been moved. */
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
  return (
    !!v &&
    Array.isArray(v.centroid) &&
    typeof v.samples === 'number' &&
    typeof v.modelSha === 'string' &&
    typeof v.dim === 'number'
  )
}

/** The parsed sealed text: the current shape, or the profiles of an earlier version. */
function parseStored(text: string): VoiceprintStoreV2 | EarlierProfile[] {
  const parsed = JSON.parse(text) as {
    version?: number
    profiles?: EarlierProfile[]
    owner?: unknown
    legacy?: unknown
  }
  if (parsed.version === 2) {
    const legacy = Array.isArray(parsed.legacy) ? parsed.legacy : []
    return {
      version: 2,
      owner: isPrint(parsed.owner) ? parsed.owner : null,
      legacy: legacy.filter(
        (p): p is LegacyPrint =>
          isPrint(p) && typeof (p as LegacyPrint).id === 'string' && typeof (p as LegacyPrint).label === 'string'
      )
    }
  }
  return Array.isArray(parsed.profiles)
    ? parsed.profiles.filter((p) => typeof p.name === 'string' && Array.isArray(p.centroid))
    : []
}

export function createVoiceprintStore(deps: VoiceprintStoreDeps): VoiceprintStore {
  const sealedPath = (): string => join(dirname(deps.path()), 'voiceprints.bin')
  let stamp: string | null | undefined
  const stampReady = deps.modelSha().then(
    (sha) => void (stamp = sha),
    () => void (stamp = null)
  )

  /** The file's bytes, or null when it is absent or unreadable. */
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
      /* absent, or retried at the next start */
    }
  }
  /** Atomic write of the sealed store. Throws when sealing fails: plaintext is never the fallback. */
  const writeSealed = (data: VoiceprintStoreV2): void => {
    const p = sealedPath()
    const tmp = `${p}.tmp`
    writeFileSync(tmp, deps.seal.encrypt(JSON.stringify(data)), { mode: 0o600 }) // userData always exists
    renameSync(tmp, p)
  }

  /** Every profile of an earlier version becomes a legacy entry, undecided, stamped with the model of this moment. */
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
  const load = (): VoiceprintStoreV2 => {
    if (cache) return cache
    const sealedBytes = readBytes(sealedPath())
    const clearBytes = sealedBytes ? null : readBytes(deps.path())
    if (sealedBytes) removeFile(deps.path()) // a clear file left beside a sealed store (a crash between two steps)
    let stored: VoiceprintStoreV2 | EarlierProfile[]
    try {
      if (sealedBytes) stored = parseStored(deps.seal.decrypt(sealedBytes))
      else if (clearBytes) stored = parseStored(clearBytes.toString('utf8'))
      else return (cache = emptyStore())
    } catch {
      return (cache = emptyStore())
    }
    if (!Array.isArray(stored)) return (cache = stored)
    if (stamp === undefined) return migrated(stored, '') // the stamp is not known yet: nothing is written or cached
    const data = migrated(stored, stamp ?? '')
    try {
      writeSealed(data)
      const back = readBytes(sealedPath())
      const check = back ? parseStored(deps.seal.decrypt(back)) : null
      if (!check || Array.isArray(check) || check.legacy.length !== data.legacy.length) {
        throw new Error('sealed copy does not match')
      }
      removeFile(deps.path())
      deps.audit('voiceprint.migration', { decision: 'pending', count: data.legacy.length })
    } catch (e) {
      deps.warn?.('voiceprint migration deferred', e)
    }
    return (cache = data)
  }

  const save = (data: VoiceprintStoreV2): boolean => {
    try {
      writeSealed(data)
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
      const had = data.owner !== null
      data.owner = print
      if (!save(data)) return
      if (print) deps.audit('voiceprint.owner', { action: 'learned' })
      else if (had) deps.audit('voiceprint.owner', { action: 'deleted' })
    },
    decideLegacy: (id, decision) => {
      const data = load()
      const index = data.legacy.findIndex((p) => p.id === id)
      if (index < 0) return false
      if (decision === 'keep') data.legacy[index].decision = 'keep'
      else data.legacy.splice(index, 1)
      if (save(data)) deps.audit('voiceprint.migration', { decision, id })
      return true
    },
    forgetAll: () => {
      const data = load()
      const had = data.owner !== null
      data.owner = null
      data.legacy = []
      if (save(data) && had) deps.audit('voiceprint.owner', { action: 'deleted' })
    },
    invalidate: () => {
      cache = null
    },
    ready: async () => {
      await stampReady
      cache = null
      load()
    }
  }
}
