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

const COMMANDS = new Set([
  'mic',
  'arm',
  'disarm',
  'open',
  'seal',
  'cancel',
  'view',
  'release',
  'cues',
  'cue',
  'presentation',
  'whisper',
  'pasteHint',
  'preview',
  'dismiss',
  'audioWarning',
  'previewPulse'
])
const VIEW_STATES = new Set(['starting', 'listening', 'thinking', 'inserting', 'done', 'failed'])
const CUES = new Set(['start', 'stop', 'lock', 'done', 'warning', 'command', 'error'])
const STYLES = new Set(['pill', 'caret', 'glass', 'slit', 'circle', 'sliver', 'pip'])
const PILL_LAYOUTS = new Set(['glass', 'compact', 'minimal'])
const GLASS_TINTS = new Set(['clear', 'violet', 'blue', 'mint', 'amber', 'pink', 'graphite'])
const GLASS_SIZES = new Set(['small', 'medium', 'large'])
const AUDIO_WARNINGS = new Set(['clipping', 'low-snr', 'clamshell-mic', 'mic-missing'])
const EVENTS = new Set(['ready', 'opened', 'frame', 'sealed', 'failed', 'action'])

const text = (v: unknown, max: number): boolean => typeof v === 'string' && v.length > 0 && v.length <= max
const optionalText = (v: unknown, max: number): boolean => v === undefined || v === null || text(v, max)
const count = (v: unknown, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max

function wellFormedWarning(w: unknown): boolean {
  if (w === null || w === undefined) return true
  if (typeof w !== 'object') return false
  const rec = w as Record<string, unknown>
  return typeof rec.kind === 'string' && AUDIO_WARNINGS.has(rec.kind) && text(rec.message, 120)
}

function wellFormedCommand(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false
  const c = payload as Record<string, unknown>
  if (typeof c.type !== 'string' || !COMMANDS.has(c.type)) return false
  switch (c.type) {
    case 'open':
      return text(c.turnId, 64) && count(c.maxMs, 60_000) && count(c.warmMs, 60_000)
    case 'mic':
      return typeof c.label === 'string' && c.label.length <= 200
    case 'seal':
    case 'cancel':
      return text(c.turnId, 64)
    case 'cues':
      return typeof c.enabled === 'boolean'
    case 'cue':
      return typeof c.cue === 'string' && CUES.has(c.cue)
    case 'presentation': {
      const p = c.presentation as Record<string, unknown> | null
      return (
        typeof p === 'object' &&
        p !== null &&
        typeof p.style === 'string' &&
        STYLES.has(p.style) &&
        typeof p.pillLayout === 'string' &&
        PILL_LAYOUTS.has(p.pillLayout) &&
        typeof p.glassTint === 'string' &&
        GLASS_TINTS.has(p.glassTint) &&
        typeof p.glassSize === 'string' &&
        GLASS_SIZES.has(p.glassSize) &&
        typeof p.glassIdleOpacity === 'number' &&
        p.glassIdleOpacity >= 0.35 &&
        p.glassIdleOpacity <= 1 &&
        (p.handsFree === undefined || typeof p.handsFree === 'boolean') &&
        optionalText(p.engineLabel, 40) &&
        optionalText(p.languageLabel, 24) &&
        optionalText(p.micLabel, 48) &&
        (p.livePillPreview === undefined || typeof p.livePillPreview === 'boolean')
      )
    }
    case 'whisper': {
      if (c.whisper === null) return true
      const w = c.whisper as Record<string, unknown> | null
      return (
        typeof w === 'object' && w !== null && text(w.heard, 80) && text(w.written, 80) && optionalText(w.undoId, 64)
      )
    }
    case 'pasteHint': {
      if (c.hint === null) return true
      const h = c.hint as Record<string, unknown> | null
      return (
        typeof h === 'object' &&
        h !== null &&
        (h.shortcut === 'Cmd+V' || h.shortcut === 'Ctrl+V') &&
        optionalText(h.reason, 80)
      )
    }
    case 'preview':
      return typeof c.text === 'string' && c.text.length <= 240
    case 'dismiss':
      return c.style === undefined || c.style === 'poof' || c.style === 'fade'
    case 'audioWarning':
      return wellFormedWarning(c.warning)
    case 'previewPulse':
      return c.durationMs === undefined || count(c.durationMs, 10_000)
    case 'view': {
      const v = c.view as Record<string, unknown> | null
      return (
        typeof v === 'object' &&
        v !== null &&
        typeof v.state === 'string' &&
        VIEW_STATES.has(v.state) &&
        (v.message === null || text(v.message, 120)) &&
        (v.handsFree === undefined || typeof v.handsFree === 'boolean') &&
        optionalText(v.previewText, 120) &&
        optionalText(v.engineLabel, 40) &&
        optionalText(v.languageLabel, 24) &&
        wellFormedWarning(v.audioWarning)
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

// 004 FR-002: hand the page the device tier main passed as a launch argument (equals DEVICE_TIER_ARG_PREFIX and
// DEVICE_TIERS in @shared/perf-onboarding-compositor, pinned by a test). Inline, not imported: see the note above.
const TIER_ARG = '--metis-device-tier='
const TIERS = ['ultra-low-end', 'low-end', 'mid-range', 'high-end']
const tierRaw = process.argv.find((a) => a.startsWith(TIER_ARG))?.slice(TIER_ARG.length)
const deviceTier = TIERS.find((t) => t === tierRaw)
if (deviceTier) contextBridge.exposeInMainWorld('metisPerf', { deviceTier })
