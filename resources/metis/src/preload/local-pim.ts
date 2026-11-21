export function createLocalPimPreloadApi(ipc: { invoke: (channel: string, payload?: unknown) => Promise<unknown> }): {
  localPim: { read: () => Promise<unknown>; requestAccess: () => Promise<unknown> }
} {
  return {
    localPim: {
      read: () => ipc.invoke('local-pim:read'),
      requestAccess: () => ipc.invoke('local-pim:request-access', { confirmed: false })
    }
  }
}
