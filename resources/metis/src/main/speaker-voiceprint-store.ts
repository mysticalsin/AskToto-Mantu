/** The sealed voiceprint store (stub: inert until the build stage). */
export const OPERATOR_PROFILE_NAME = '__operator__'
export const LEGACY_OPERATOR_ID = 'legacy-operator'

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

export function createVoiceprintStore(_deps: VoiceprintStoreDeps): VoiceprintStore {
  return {
    load: () => ({ version: 2, owner: null, legacy: [] }),
    setOwner: () => undefined,
    decideLegacy: () => false,
    forgetAll: () => undefined,
    invalidate: () => undefined,
    ready: () => Promise.resolve()
  }
}
