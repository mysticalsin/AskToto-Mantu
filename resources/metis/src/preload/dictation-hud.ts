import { contextBridge, ipcRenderer } from 'electron'

/**
 * Preload for the dictation HUD: it receives commands from main and sends events back, on two fixed channels, and
 * can reach nothing else. The channel names equal DICTATION_HUD_IPC (pinned by a test). Only types would be imported
 * from shared: a value import shared with another preload would make Rollup split a chunk, and a sandboxed preload
 * cannot require() secondary chunks. So commands are checked here by shape, and a malformed one is dropped; main
 * re-validates every event with its schema before it trusts one.
 */
const COMMAND_CHANNEL = 'dictation-hud:command'
const EVENT_CHANNEL = 'dictation-hud:event'

const COMMANDS = new Set(['arm', 'disarm', 'open', 'seal', 'cancel', 'view', 'release', 'cues', 'partial'])
const VIEW_STATES = new Set(['starting', 'listening', 'thinking', 'inserting', 'done', 'failed'])
const EVENTS = new Set(['ready', 'opened', 'frame', 'sealed', 'failed'])

const text = (v: unknown, max: number): boolean => typeof v === 'string' && v.length > 0 && v.length <= max
const count = (v: unknown, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max

function wellFormedCommand(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false
  const c = payload as Record<string, unknown>
  if (typeof c.type !== 'string' || !COMMANDS.has(c.type)) return false
  switch (c.type) {
    case 'open':
      return text(c.turnId, 64) && count(c.maxMs, 60_000) && count(c.warmMs, 60_000)
    case 'seal':
    case 'cancel':
      return text(c.turnId, 64)
    case 'cues':
      return typeof c.enabled === 'boolean'
    case 'partial':
      return text(c.text, 240)
    case 'view': {
      const v = c.view as Record<string, unknown> | null
      return (
        typeof v === 'object' &&
        v !== null &&
        typeof v.state === 'string' &&
        VIEW_STATES.has(v.state) &&
        (v.message === null || text(v.message, 120))
      )
    }
    default:
      return true
  }
}

const api = {
  onCommand(listener: (command: unknown) => void): () => void {
    const handler = (_event: unknown, payload: unknown): void => {
      if (wellFormedCommand(payload)) listener(payload)
    }
    ipcRenderer.on(COMMAND_CHANNEL, handler)
    return () => ipcRenderer.removeListener(COMMAND_CHANNEL, handler)
  },
  send(event: unknown): void {
    if (typeof event !== 'object' || event === null) return
    const type = (event as { type?: unknown }).type
    if (typeof type !== 'string' || !EVENTS.has(type)) return
    ipcRenderer.send(EVENT_CHANNEL, event)
  }
}

contextBridge.exposeInMainWorld('metisDictationHud', api)
