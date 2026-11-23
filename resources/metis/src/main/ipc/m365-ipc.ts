import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  M365_IPC,
  M365_STATUSES,
  M365_VIEW_ERRORS,
  M365ConnectPayloadSchema,
  type M365Failure,
  type M365StatusViewDto,
  type M365ViewError
} from '@shared/m365'
import { assertAllowedM365Scope } from '@shared/m365-scopes'
import type { M365Account } from '../features/m365/m365-account'

export interface M365IpcDeps {
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  account: Pick<M365Account, 'status' | 'connect' | 'disconnect'>
  /** The org's admin-consent link for the three read scopes, or null when none may be offered (policy / no config). */
  adminConsentUrl(): string | null
}

const AUTH: M365Failure = { ok: false, error: 'auth_required' }
const INVALID: M365Failure = { ok: false, error: 'invalid_input' }
const FAILED: M365Failure = { ok: false, error: 'failed' }

/** Rebuilds the view from a closed vocabulary so no token, URL or server text can ride along. */
function toDto(raw: {
  status: string
  grantedScopes: readonly string[]
  error?: string
  connecting?: boolean
}): M365StatusViewDto {
  const status = (M365_STATUSES as readonly string[]).includes(raw.status)
    ? (raw.status as M365StatusViewDto['status'])
    : 'not_connected'
  const grantedScopes: string[] = []
  for (const s of raw.grantedScopes) {
    try {
      assertAllowedM365Scope(s)
      grantedScopes.push(s)
    } catch {
      /* outside the allowlist: dropped */
    }
  }
  const dto: M365StatusViewDto = { status, grantedScopes }
  if (raw.error && (M365_VIEW_ERRORS as readonly string[]).includes(raw.error)) dto.error = raw.error as M365ViewError
  if (raw.connecting === true) dto.connecting = true
  return dto
}

/**
 * Settings-owned Microsoft 365 connection. Every channel is main-window-gated and signed-in only. Payloads are
 * strict: the renderer picks sources, never scopes. Responses carry scope names and closed codes, never a token.
 */
export function registerM365Ipc(ipcMain: Pick<IpcMain, 'handle'>, deps: M365IpcDeps): void {
  const handle = <T>(
    channel: string,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } } | null,
    run: (input: T) => Promise<unknown> | unknown
  ): void => {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown) => {
      deps.assertMainWindow(event)
      if (!deps.requireAuth()) return AUTH
      let input = undefined as T
      if (schema) {
        const parsed = schema.safeParse(raw ?? {})
        if (!parsed.success) return INVALID
        input = parsed.data
      } else if (raw !== undefined && raw !== null && !(typeof raw === 'object' && Object.keys(raw).length === 0)) {
        return INVALID
      }
      try {
        return await run(input)
      } catch {
        return FAILED
      }
    })
  }

  handle(M365_IPC.status, null, async () => ({ ok: true, view: toDto(await deps.account.status()) }))
  handle(M365_IPC.connect, M365ConnectPayloadSchema, async (input) => ({
    ok: true,
    view: toDto(await deps.account.connect(input.sources))
  }))
  handle(M365_IPC.disconnect, null, async () => ({ ok: true, view: toDto(await deps.account.disconnect()) }))
  handle(M365_IPC.adminConsentUrl, null, () => {
    const url = deps.adminConsentUrl()
    return url ? { ok: true, url } : { ok: false, error: 'unavailable' }
  })
}
