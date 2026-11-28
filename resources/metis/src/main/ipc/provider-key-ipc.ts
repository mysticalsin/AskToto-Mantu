import type { IpcMainInvokeEvent } from 'electron'
import { PROVIDER_KEY_IPC, UNKNOWN_KEY_MESSAGE, scrubKey, type VerifyKeyResult } from '@shared/provider-key-detect'

const MAX_KEY_LENGTH = 512

export interface ProviderKeyHandlerDeps {
  event: IpcMainInvokeEvent
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  verify: (key: string) => Promise<VerifyKeyResult>
}

export interface ProviderKeyIpcDeps {
  ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent, payload: unknown) => unknown) => void }
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  verify: (key: string) => Promise<VerifyKeyResult>
  notice: () => string | null
}

export async function handleVerifyProviderKey(
  payload: unknown,
  deps: ProviderKeyHandlerDeps
): Promise<VerifyKeyResult> {
  deps.assertMainWindow(deps.event)
  if (!deps.requireAuth()) return { ok: false, message: 'Sign in with your Mantu account first.' }
  const key = readKey(payload)
  if (!key) return { ok: false, message: UNKNOWN_KEY_MESSAGE }
  const result = await deps.verify(key)
  if (!result.ok) return { ok: false, message: scrubKey(result.message, key) || UNKNOWN_KEY_MESSAGE }
  // The renderer saves after it confirms this paste is still the latest. Saving here would let a
  // slower, older paste overwrite the key the person just confirmed.
  return { ...result, message: scrubKey(result.message, key) || result.message }
}

export function registerProviderKeyIpc(deps: ProviderKeyIpcDeps): void {
  deps.ipcMain.handle(PROVIDER_KEY_IPC.verify, (event, payload) =>
    handleVerifyProviderKey(payload, { ...deps, event })
  )
  deps.ipcMain.handle(PROVIDER_KEY_IPC.notice, (event) => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return null
    return deps.notice()
  })
}

function readKey(payload: unknown): string | null {
  const raw =
    typeof payload === 'string'
      ? payload
      : payload && typeof payload === 'object' && 'key' in payload
        ? (payload as { key: unknown }).key
        : null
  if (typeof raw !== 'string') return null
  const key = raw.trim()
  if (!key || key.length > MAX_KEY_LENGTH) return null
  return key
}
