import type { IpcRenderer } from 'electron'
import { IPC } from '@shared/ipc'

export function createMeetingSendPreloadApi(ipc: IpcRenderer) {
  return {
    meetingSendConsentRead: (id: string): Promise<'agree' | 'decline' | null> =>
      ipc.invoke(IPC.meetingSendConsentRead, { id }),
    meetingSendConsentWrite: (input: {
      id: string
      choice: 'agree' | 'decline'
    }): Promise<{ ok: boolean; ids: string[] }> => ipc.invoke(IPC.meetingSendConsentWrite, input),
    meetingSendConsentPending: (): Promise<string[]> => ipc.invoke(IPC.meetingSendConsentPending),
    onMeetingSendNeeded: (cb: (payload: { id: string }) => void): (() => void) => {
      const handler = (_event: unknown, payload: { id: string }): void => cb(payload)
      ipc.on(IPC.meetingSendConsentNeeded, handler)
      return () => ipc.removeListener(IPC.meetingSendConsentNeeded, handler)
    }
  }
}
