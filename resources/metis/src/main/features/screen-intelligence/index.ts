/**
 * Unified Live Screen Intelligence coordinator for Métis.
 * Shared backbone for BOTH the Capture Screen button AND in-meeting Summarize Screen,
 * combining Privacy Exclusions, Adaptive Scheduling, Accessibility-first extraction,
 * off-main Rust OCR, Context Delta Engine, and bounded local SQLite event storage.
 */
import { freemem, totalmem } from 'node:os'
import { sanitizeAccessibilitySnapshot, type AccessibilitySnapshot } from './accessibility-layer'
import { decideAdaptiveCapture, type AdaptiveScheduleDecision, type AdaptiveSchedulerSignals } from './adaptive-scheduler'
import { ScreenContextDeltaEngine, type ScreenContextDelta, type ScreenDataSource } from './context-delta'
import { isSensitiveScreenTarget } from './privacy'
import { ScreenEventStore, type ScreenEventStoreOptions, type StoredScreenEvent } from './screen-event-store'

export {
  isSensitiveScreenTarget,
  isPasswordAccessibilityNode,
  containsPrivateBrowserChrome,
  isBrowserTarget,
  isSelfMetisTarget,
  DEFAULT_EXCLUDED_APPS
} from './privacy'
export {
  decideAdaptiveCapture,
  ADAPTIVE_IDLE_MS,
  ADAPTIVE_NORMAL_MS,
  ADAPTIVE_ACTIVE_MS,
  type AdaptiveSchedulerSignals,
  type AdaptiveScheduleDecision
} from './adaptive-scheduler'
export { sanitizeAccessibilitySnapshot, type AccessibilitySnapshot, type AccessibilityElement } from './accessibility-layer'
export { ScreenContextDeltaEngine, type ScreenContextDelta, type ScreenStateSnapshot } from './context-delta'
export { ScreenEventStore, type StoredScreenEvent, type ScreenEventStoreOptions } from './screen-event-store'

export interface LiveScreenObservation {
  timestamp?: number
  appId?: string
  appName?: string
  windowTitle?: string
  visualHash: string
  ocrLines?: readonly string[]
  ocrConfidence?: number
  accessibility?: AccessibilitySnapshot | null
  privateViewOn?: boolean
  privateWindow?: boolean
  extraExcludedApps?: readonly string[]
}

export interface LiveScreenStatus {
  pausedByUser: boolean
  storageBackend: 'sqlite' | 'memory'
  storedEvents: number
  lastCaptureAt: number | null
  lastApplication: string | null
  lastSource: ScreenDataSource | null
  droppedFrames: number
}

export class LiveScreenIntelligence {
  readonly deltas: ScreenContextDeltaEngine
  readonly store: ScreenEventStore
  private pausedByUser = false
  private droppedFrames = 0
  private readonly now: () => number

  constructor(options: { store?: ScreenEventStoreOptions; now?: () => number; maxDeltas?: number } = {}) {
    this.now = options.now ?? (() => Date.now())
    this.deltas = new ScreenContextDeltaEngine(options.maxDeltas ?? 12)
    this.store = new ScreenEventStore(options.store)
  }

  pause(): void {
    this.pausedByUser = true
  }

  resume(): void {
    this.pausedByUser = false
  }

  isPaused(): boolean {
    return this.pausedByUser
  }

  schedule(signals: Omit<AdaptiveSchedulerSignals, 'pausedByUser' | 'freeMemoryRatio'> & { freeMemoryRatio?: number }): AdaptiveScheduleDecision {
    const freeRatio =
      signals.freeMemoryRatio !== undefined
        ? signals.freeMemoryRatio
        : totalmem() > 0
          ? freemem() / totalmem()
          : 0.5
    const decision = decideAdaptiveCapture({
      ...signals,
      pausedByUser: this.pausedByUser,
      freeMemoryRatio: freeRatio
    })
    if (decision.dropStaleFrame) this.droppedFrames += 1
    return decision
  }

  /**
   * Ingest one observation from Accessibility and/or off-main OCR.
   * Automatically enforces privacy exclusions, fuses AX + OCR, computes incremental delta,
   * and persists only meaningful structured events to SQLite (zero raw screenshots).
   */
  observe(obs: LiveScreenObservation): ScreenContextDelta | null {
    const ts = obs.timestamp ?? this.now()
    const exclusion = isSensitiveScreenTarget({
      appId: obs.appId,
      appName: obs.appName,
      windowTitle: obs.windowTitle,
      ocrLines: obs.ocrLines,
      privateViewOn: obs.privateViewOn,
      privateWindow: obs.privateWindow,
      extraExcludedApps: obs.extraExcludedApps
    })
    if (exclusion.excluded) {
      if (exclusion.reason === 'private-view') this.clear()
      return null
    }

    const ax = obs.accessibility
      ? sanitizeAccessibilitySnapshot(obs.accessibility, obs.extraExcludedApps, obs.privateViewOn)
      : null
    if (ax?.excluded) return null

    const ocrLines = (obs.ocrLines ?? []).filter((l) => l.trim().length > 0)
    let lines: string[] = []
    let source: ScreenDataSource = 'ocr'
    let confidence = obs.ocrConfidence ?? 0.9

    if (ax && ax.sufficientWithoutOcr && ocrLines.length === 0) {
      lines = ax.lines
      source = 'ax'
      confidence = 0.98
    } else if (ax && ax.lines.length > 0 && ocrLines.length > 0) {
      lines = [...ax.lines, ...ocrLines]
      source = 'hybrid'
      confidence = Math.max(0.92, obs.ocrConfidence ?? 0.9)
    } else if (ax && ax.lines.length > 0) {
      lines = ax.lines
      source = 'ax'
      confidence = 0.95
    } else {
      lines = ocrLines
      source = 'ocr'
      confidence = obs.ocrConfidence ?? 0.9
    }

    const delta = this.deltas.observe({
      timestamp: ts,
      application: ax?.appName || obs.appName || obs.appId || '',
      windowTitle: ax?.windowTitle || obs.windowTitle || '',
      visualHash: obs.visualHash,
      lines,
      controls: ax?.controlsSummary ?? [],
      source,
      confidence
    })

    if (delta.meaningful) {
      this.store.record(delta)
    }
    return delta
  }

  /** Structured prompt context for Capture Screen, in-meeting Summarize Screen, and screen follow-ups. */
  buildPromptContext(maxChars = 6_000): string | null {
    return this.deltas.formatContextForPrompt(this.now(), maxChars)
  }

  recentEvents(limit = 15): StoredScreenEvent[] {
    return this.store.recent(limit)
  }

  searchHistory(query: string, limit = 15): StoredScreenEvent[] {
    return this.store.search(query, limit)
  }

  status(): LiveScreenStatus {
    const latest = this.deltas.latestState()
    return {
      pausedByUser: this.pausedByUser,
      storageBackend: this.store.backend,
      storedEvents: this.store.count(),
      lastCaptureAt: latest?.timestamp ?? null,
      lastApplication: latest?.application ?? null,
      lastSource: latest?.source ?? null,
      droppedFrames: this.droppedFrames
    }
  }

  clear(): void {
    this.deltas.clear()
    this.store.clear()
  }

  close(): void {
    this.deltas.clear()
    this.store.close()
  }
}

let sharedEngine: LiveScreenIntelligence | null = null

export function getLiveScreenIntelligence(options?: { store?: ScreenEventStoreOptions }): LiveScreenIntelligence {
  if (!sharedEngine) sharedEngine = new LiveScreenIntelligence(options)
  return sharedEngine
}

export function resetLiveScreenIntelligenceForTests(): void {
  sharedEngine?.close()
  sharedEngine = null
}
