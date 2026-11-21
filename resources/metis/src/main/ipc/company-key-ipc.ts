import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC, SetApiKeyPayloadSchema } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { PERSONAL_KEY_REFUSAL, refusePersonalKey } from '../company-key-policy'
import type { auditLog } from '../logger'

export interface CompanyKeyIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  hasKeysMap: () => Record<string, boolean>
  setApiKey: (provider: ProviderId, key: string) => void
  retireDustOAuthSession: () => unknown
  resetProviderHealth: (provider: ProviderId) => void
  resetHeadroom: (provider: ProviderId) => void
  auditLog: typeof auditLog
}

/**
 * The key-write handlers of the company app. A personal provider key is refused (the Operator or a connected CLI
 * answers instead); only Dust, the workspace sign-in token, is stored. Every handler is main-window-gated.
 */
export function registerCompanyKeyIpc(deps: CompanyKeyIpcDependencies): void {
  deps.ipcMain.handle(IPC.setApiKey, (e, payload: unknown) => {
    deps.assertMainWindow(e)
    // Trust boundary is main, not the renderer: an unauthenticated caller persists nothing and gets the unchanged map.
    if (!deps.requireAuth()) return { hasKeys: deps.hasKeysMap() }
    const parsed = SetApiKeyPayloadSchema.parse(payload)
    const refusal = refusePersonalKey(parsed.provider)
    if (refusal) return { ...refusal, hasKeys: deps.hasKeysMap() }
    deps.setApiKey(parsed.provider, parsed.key)
    if (parsed.provider === 'dust' && parsed.key.trim()) deps.retireDustOAuthSession() // a pasted key must outlive OAuth refresh
    // The recorded "this key is broken" verdict and budget snapshot were about the OLD credential.
    deps.resetProviderHealth(parsed.provider)
    deps.resetHeadroom(parsed.provider)
    // setApiKey() treats an empty key as "clear": audit the actual effect, not just the channel name.
    deps.auditLog(parsed.key.trim() ? 'key.set' : 'key.removed', { provider: parsed.provider })
    return { hasKeys: deps.hasKeysMap() }
  })

  // The shipped Cloudflare key is no longer seeded or restored (company app).
  deps.ipcMain.handle(IPC.restoreEmbeddedCloudflareKey, (e) => {
    deps.assertMainWindow(e)
    if (!deps.requireAuth()) return { ok: false, error: 'Unlock Metis first.', hasKeys: deps.hasKeysMap() }
    return { ...PERSONAL_KEY_REFUSAL, hasKeys: deps.hasKeysMap() }
  })

  deps.ipcMain.handle(IPC.cloudflareConnect, (e) => {
    deps.assertMainWindow(e)
    return PERSONAL_KEY_REFUSAL // retired with personal keys; the Settings control goes in a later change
  })
}
