import { contextBridge, ipcRenderer } from 'electron'

/**
 * Preload for the connector confirm window (G97, S-04): it reaches the `connector-confirm:*` channels and nothing else
 * of the overlay's API. Every reply is returned as `unknown`; the page validates it against the shared contract before
 * it shows anything. Main accepts these calls only from this window's own top frame, so this file is not the trust
 * boundary, and the overlay's preload no longer carries them at all.
 *
 * Channel names are string literals ON PURPOSE (they equal CONNECTOR_CONFIRM_IPC in @shared/connector-confirm, pinned
 * by a test): a value import shared with the main preload would make Rollup split a chunk, and a sandboxed preload
 * cannot require() secondary chunks.
 */
const api = {
  current: (): Promise<unknown> => ipcRenderer.invoke('connector-confirm:current'),
  decide: (input: { proposalId: string; nonce: string; argsHash: string; confirm: boolean }): Promise<unknown> =>
    ipcRenderer.invoke('connector-confirm:decide', input),
  cancel: (input: { proposalId: string; nonce: string }): Promise<unknown> =>
    ipcRenderer.invoke('connector-confirm:cancel', input),
  onChanged(listener: (state: unknown) => void): () => void {
    const handler = (_event: unknown, state: unknown): void => listener(state)
    ipcRenderer.on('connector-confirm:state', handler)
    return () => ipcRenderer.removeListener('connector-confirm:state', handler)
  }
}

export type ConfirmWindowPreloadApi = typeof api

contextBridge.exposeInMainWorld('metisConfirm', api)
