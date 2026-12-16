import { contextBridge, ipcRenderer } from 'electron'

/**
 * Preload for the right-edge Coach window. It reaches the coach-edge channels and nothing else: no page listeners, no
 * conversation, meeting or microphone channels. The window used to load the full overlay preload, whose page-wide click
 * listeners call main-window-only channels; main refuses those from any other window, so each click logged refusals.
 *
 * Channel names are string literals ON PURPOSE (they equal COACH_EDGE_IPC, COACH_EDGE_STATE in @shared/coach-edge,
 * pinned by a test): a value import shared with the main preload would make Rollup split a chunk, and a sandboxed
 * preload cannot require() secondary chunks. Main re-checks the sender and the action on every call.
 */
const IPC = 'coach-edge'
const STATE = 'coach-edge:state'

const call = (op: string, payload?: unknown): Promise<void> =>
  ipcRenderer.invoke(IPC, op, payload).then(() => undefined)

// Capture any initial view pushed during did-finish-load before React mounts useEffect.
let hasLatestView = false
let latestView: unknown = null
ipcRenderer.on(STATE, (_event: unknown, payload: unknown) => {
  hasLatestView = true
  latestView = payload
})

const api = {
  coachEdge: {
    open: (heightPx?: number): Promise<void> => call('open', heightPx),
    shut: (): Promise<void> => call('shut'),
    act: (action: unknown): Promise<void> => call('act', action),
    /** True while the pointer is inside the coach chrome. Main ignores clicks until then. */
    hit: (inside: boolean): Promise<void> => call('hit', inside),
    /** The published view. Returns the unsubscribe. */
    onView(listener: (view: unknown) => void): () => void {
      const handler = (_event: unknown, payload: unknown): void => listener(payload)
      ipcRenderer.on(STATE, handler)
      if (hasLatestView) listener(latestView)
      return () => void ipcRenderer.removeListener(STATE, handler)
    }
  }
}

contextBridge.exposeInMainWorld('toto', api)

// 004 FR-002: hand the page the device tier main passed as a launch argument (equals DEVICE_TIER_ARG_PREFIX and
// DEVICE_TIERS in @shared/perf-onboarding-compositor, pinned by a test). Inline, not imported: see the note above.
const TIER_ARG = '--metis-device-tier='
const TIERS = ['ultra-low-end', 'low-end', 'mid-range', 'high-end']
const tierRaw = process.argv.find((a) => a.startsWith(TIER_ARG))?.slice(TIER_ARG.length)
const deviceTier = TIERS.find((t) => t === tierRaw)
if (deviceTier) contextBridge.exposeInMainWorld('metisPerf', { deviceTier })
