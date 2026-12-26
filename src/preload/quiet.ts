import type { IpcRenderer } from 'electron'
import { QUIET_IPC } from '../shared/quiet-ipc'
import type { QuietAction, QuietDeferredBatch, QuietOutputChannel, QuietPolicy } from '../shared/quiet-mode-settings'

type Unsub = () => void

/** Quiet-mode bridge (G68): read the policy, hear a change, offer one unsolicited output, hear a coalesced release. */
export function createQuietPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>): {
  getQuietPolicy(): Promise<QuietPolicy>
  quietOutputOffer(channel: QuietOutputChannel): Promise<QuietAction>
  onQuietPolicyChanged(cb: (policy: QuietPolicy) => void): Unsub
  onQuietOutputReleased(cb: (batch: QuietDeferredBatch) => void): Unsub
} {
  return {
    getQuietPolicy: () => ipc.invoke(QUIET_IPC.policyGet),
    quietOutputOffer: (channel) => ipc.invoke(QUIET_IPC.outputOffer, channel),
    onQuietPolicyChanged: (cb) => {
      const handler = (_e: unknown, policy: QuietPolicy): void => cb(policy)
      ipc.on(QUIET_IPC.policyChanged, handler)
      return () => ipc.removeListener(QUIET_IPC.policyChanged, handler)
    },
    onQuietOutputReleased: (cb) => {
      const handler = (_e: unknown, batch: QuietDeferredBatch): void => cb(batch)
      ipc.on(QUIET_IPC.outputReleased, handler)
      return () => ipc.removeListener(QUIET_IPC.outputReleased, handler)
    }
  }
}
