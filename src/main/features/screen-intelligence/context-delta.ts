/**
 * Incremental Screen Context & Context Delta Engine.
 * Compares previous screen state against current state, strips transient noise
 * (clocks, tiny cursor blips, unchanged content), and maintains a compact bounded
 * rolling buffer of meaningful screen changes for real-time AI grounding.
 */

export type ScreenDataSource = 'ax' | 'ocr' | 'hybrid'

export interface ScreenObservationInput {
  timestamp: number
  application: string
  windowTitle: string
  visualHash: string
  lines: readonly string[]
  controls?: readonly string[]
  source: ScreenDataSource
  confidence: number
  imageReference?: string
}

export interface ScreenContextDelta {
  timestamp: number
  application: string
  windowTitle: string
  eventType: 'app_switch' | 'screen_change' | 'initial' | 'unchanged'
  source: ScreenDataSource
  visualHash: string
  addedLines: string[]
  removedLines: string[]
  changedControls: string[]
  screenSummary: string
  confidence: number
  imageReference?: string
  meaningful: boolean
}

export interface ScreenStateSnapshot {
  timestamp: number
  application: string
  windowTitle: string
  visualHash: string
  source: ScreenDataSource
  confidence: number
  lines: string[]
  controls: string[]
  summary: string
}

const CLOCK_ONLY_RE = /^\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?$/i
const BATTERY_ONLY_RE = /^\d{1,3}%$/
const NOISE_LINE_RE = /^[\s•·▪▫—–\-_|/\\.,:;!?()[\]{}<>*+~`'"]+$/
const MAX_STORED_LINES = 140
const MAX_DELTA_LINES = 30
const MAX_ROLLING_DELTAS = 12
const MAX_PROMPT_CHARS = 6_000

export function normalizeScreenLine(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

export function isTransientNoiseLine(line: string): boolean {
  if (line.length <= 1) return true
  if (CLOCK_ONLY_RE.test(line)) return true
  if (BATTERY_ONLY_RE.test(line)) return true
  if (NOISE_LINE_RE.test(line)) return true
  return false
}

export function extractSignificantLines(rawLines: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of rawLines) {
    const line = normalizeScreenLine(raw)
    if (!line || isTransientNoiseLine(line)) continue
    if (seen.has(line)) continue
    seen.add(line)
    out.push(line)
    if (out.length >= MAX_STORED_LINES) break
  }
  return out
}

function summarizeState(app: string, title: string, lines: readonly string[]): string {
  const header = [app, title].filter(Boolean).join(' - ')
  const head = lines.slice(0, 3).join(' · ')
  const combined = header && head ? `${header}: ${head}` : header || head || 'Active screen'
  return combined.slice(0, 240)
}

export class ScreenContextDeltaEngine {
  private current: ScreenStateSnapshot | null = null
  private history: ScreenContextDelta[] = []
  private readonly maxHistory: number

  constructor(maxHistory = MAX_ROLLING_DELTAS) {
    this.maxHistory = Math.max(1, maxHistory)
  }

  observe(input: ScreenObservationInput): ScreenContextDelta {
    const app = normalizeScreenLine(input.application)
    const title = normalizeScreenLine(input.windowTitle)
    const lines = extractSignificantLines(input.lines)
    const controls = extractSignificantLines(input.controls ?? []).slice(0, 20)
    const summary = summarizeState(app, title, lines)
    const prev = this.current

    if (!prev) {
      const delta: ScreenContextDelta = {
        timestamp: input.timestamp,
        application: app,
        windowTitle: title,
        eventType: 'initial',
        source: input.source,
        visualHash: input.visualHash,
        addedLines: lines.slice(0, MAX_DELTA_LINES),
        removedLines: [],
        changedControls: controls.slice(0, 10),
        screenSummary: summary,
        confidence: input.confidence,
        imageReference: input.imageReference,
        meaningful: lines.length > 0 || Boolean(app || title)
      }
      this.current = {
        timestamp: input.timestamp,
        application: app,
        windowTitle: title,
        visualHash: input.visualHash,
        source: input.source,
        confidence: input.confidence,
        lines,
        controls,
        summary
      }
      if (delta.meaningful) this.pushDelta(delta)
      return delta
    }

    const appOrTitleChanged = prev.application !== app || prev.windowTitle !== title
    const prevSet = new Set(prev.lines)
    const nextSet = new Set(lines)
    const addedLines = lines.filter((l) => !prevSet.has(l)).slice(0, MAX_DELTA_LINES)
    const removedLines = prev.lines.filter((l) => !nextSet.has(l)).slice(0, MAX_DELTA_LINES)

    const prevControls = new Set(prev.controls)
    const changedControls = controls.filter((c) => !prevControls.has(c)).slice(0, 10)

    const addedChars = addedLines.reduce((acc, l) => acc + l.length, 0)
    const removedChars = removedLines.reduce((acc, l) => acc + l.length, 0)
    const meaningful = appOrTitleChanged || addedChars >= 8 || removedChars >= 12 || changedControls.length > 0

    const eventType: ScreenContextDelta['eventType'] = appOrTitleChanged
      ? 'app_switch'
      : meaningful
        ? 'screen_change'
        : 'unchanged'

    const delta: ScreenContextDelta = {
      timestamp: input.timestamp,
      application: app,
      windowTitle: title,
      eventType,
      source: input.source,
      visualHash: input.visualHash,
      addedLines,
      removedLines,
      changedControls,
      screenSummary: summary,
      confidence: input.confidence,
      imageReference: input.imageReference,
      meaningful
    }

    this.current = {
      timestamp: input.timestamp,
      application: app,
      windowTitle: title,
      visualHash: input.visualHash,
      source: input.source,
      confidence: input.confidence,
      lines: lines.length > 0 ? lines : prev.lines,
      controls: controls.length > 0 ? controls : prev.controls,
      summary
    }

    if (meaningful) this.pushDelta(delta)
    return delta
  }

  private pushDelta(delta: ScreenContextDelta): void {
    this.history.push(delta)
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory)
    }
  }

  latestState(): ScreenStateSnapshot | null {
    return this.current
  }

  recentDeltas(limit = 5): ScreenContextDelta[] {
    return this.history.slice(-Math.max(1, limit))
  }

  /** Produces a compact, provider-agnostic context block usable by Capture Screen & Summarize Screen. */
  formatContextForPrompt(nowMs = Date.now(), maxChars = MAX_PROMPT_CHARS): string | null {
    const cur = this.current
    if (!cur) return null
    const ageSec = Math.max(0, Math.round((nowMs - cur.timestamp) / 1000))
    const parts: string[] = []
    parts.push(
      `Live Screen Context (${cur.source}, ${ageSec}s ago): ${cur.application || 'Active App'}${cur.windowTitle ? ` — ${cur.windowTitle}` : ''}`
    )
    if (cur.lines.length > 0) {
      parts.push('Current visible content:\n' + cur.lines.join('\n'))
    }
    const recent = this.history.slice(-4).filter((d) => d.eventType !== 'initial' && d.addedLines.length > 0)
    if (recent.length > 0) {
      const deltaLines = recent.map((d) => {
        const label = d.eventType === 'app_switch' ? `Switched to ${d.application || d.windowTitle}` : 'Changed on screen'
        return `- ${label}: ${d.addedLines.slice(0, 4).join(' | ')}`
      })
      parts.push('Recent screen changes:\n' + deltaLines.join('\n'))
    }
    const joined = parts.join('\n\n')
    return joined.length <= maxChars ? joined : joined.slice(0, maxChars) + '\n[truncated]'
  }

  clear(): void {
    this.current = null
    this.history = []
  }
}
