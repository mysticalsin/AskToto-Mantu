/**
 * Custom MCP secret store (CAP-30). A thin, Electron-free guard over the existing mcpSecrets files
 * (`key-mcp-cmcp-<24 hex>.bin`). The OS store is Electron safeStorage only: Keychain on macOS, DPAPI on Windows.
 * No second store exists for this feature.
 *
 * mcpSecrets silently falls back to its AES file backend whenever safeStorage reports unavailable. That is right
 * for a pasted provider key on Linux or in dev, but for a packaged win32/darwin build a custom MCP bearer token
 * must never quietly downgrade, so this wrapper probes the injected safeStorage first and refuses to store.
 * Platform, packaged flag and safeStorage are injected so Windows behaviour is testable on any host.
 * Nothing here logs, and no error message carries a value.
 */
import { CUSTOM_MCP_ID } from '@shared/custom-mcp'

export type SecretBackendKind = 'os-keystore' | 'file-aes' | 'unavailable'

export interface SecretStoreSafeStorage {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
}

/** The on-disk primitive (mcpSecrets in production). */
export interface SecretBackend {
  set(id: string, value: string): void
  get(id: string): string
  clear(id: string): boolean
}

export interface SecretBackendContext {
  platform: NodeJS.Platform
  isPackaged: boolean
  safeStorage: Pick<SecretStoreSafeStorage, 'isEncryptionAvailable'>
  /** ASKTOTO_LOCAL_KEYSTORE-style override: the file backend is forced on purpose. */
  localKeystore?: boolean
}

const OS_STORE_PLATFORMS: readonly NodeJS.Platform[] = ['win32', 'darwin']

export function selectSecretBackend(ctx: SecretBackendContext): SecretBackendKind {
  if (!ctx.isPackaged || ctx.localKeystore) return 'file-aes'
  if (!OS_STORE_PLATFORMS.includes(ctx.platform)) return 'file-aes'
  try {
    return ctx.safeStorage.isEncryptionAvailable() ? 'os-keystore' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export interface CustomMcpSecretStoreDeps extends SecretBackendContext {
  safeStorage: SecretStoreSafeStorage
  backend: SecretBackend
}

function assertCustomId(id: string): void {
  if (!CUSTOM_MCP_ID.test(id)) throw new Error('Not a custom MCP id.')
}

const UNAVAILABLE = 'Encryption is unavailable on this machine. Métis cannot safely store this server secret.'

export function createCustomMcpSecretStore(deps: CustomMcpSecretStoreDeps) {
  const kind = (): SecretBackendKind => selectSecretBackend(deps)
  const clear = (id: string): boolean => {
    assertCustomId(id)
    return deps.backend.clear(id)
  }
  return {
    backend: kind,
    set(id: string, value: string): void {
      assertCustomId(id)
      if (!value.trim()) {
        deps.backend.clear(id)
        return
      }
      if (kind() === 'os-keystore') {
        // Prove the OS store can encrypt right now (DPAPI profile locked, Keychain denied) before any write.
        try {
          deps.safeStorage.encryptString('probe')
        } catch {
          throw new Error(UNAVAILABLE)
        }
      } else if (kind() === 'unavailable') {
        throw new Error(UNAVAILABLE)
      }
      deps.backend.set(id, value)
    },
    get(id: string): string {
      assertCustomId(id)
      return deps.backend.get(id)
    },
    has(id: string): boolean {
      assertCustomId(id)
      return deps.backend.get(id).length > 0
    },
    clear
  }
}

export type CustomMcpSecretStore = ReturnType<typeof createCustomMcpSecretStore>
