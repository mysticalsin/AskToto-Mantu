import type { IpcRenderer } from 'electron'
import {
  M365_IPC,
  M365ConnectPayloadSchema,
  type M365ConnectPayload,
  type M365UrlResponse,
  type M365ViewResponse
} from '../shared/m365'

const INVALID = { ok: false, error: 'invalid_input' } as const

export function createM365PreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  m365: {
    status(): Promise<M365ViewResponse>
    /** Sources only; main derives the scopes from its allowlist. Resolves when the browser consent ends. */
    connect(sources: M365ConnectPayload['sources']): Promise<M365ViewResponse>
    disconnect(): Promise<M365ViewResponse>
    adminConsentUrl(): Promise<M365UrlResponse>
  }
} {
  const call = async <R>(channel: string, payload: unknown): Promise<R> => {
    try {
      return (await ipc.invoke(channel, payload)) as R
    } catch {
      return INVALID as unknown as R
    }
  }
  return {
    m365: {
      status: () => call(M365_IPC.status, {}),
      connect: async (sources) => {
        const parsed = M365ConnectPayloadSchema.safeParse({ sources })
        if (!parsed.success) return INVALID
        return call(M365_IPC.connect, parsed.data)
      },
      disconnect: () => call(M365_IPC.disconnect, {}),
      adminConsentUrl: () => call(M365_IPC.adminConsentUrl, {})
    }
  }
}
