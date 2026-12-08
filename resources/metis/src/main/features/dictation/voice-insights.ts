/**
 * R16: Personal Voice Insights Store & Pure Analytics Aggregator.
 *
 * Privacy-by-design: stores ONLY numeric/categorical metadata `{ ts, words, durationMs, appSurface, appName }`
 * with ZERO dictated text and ZERO PII.
 *
 * Computes today / 7d / 30d / all-time WPM, time saved vs 40-WPM typing baseline, top apps, active streak days,
 * and an ExCom telemetry-compatible `VoiceInsightsTelemetrySummary`.
 */
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppSurface } from './surface-polish'

export const TYPING_BASELINE_WPM = 40
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_STORED_RECORDS = 5_000
const INSIGHTS_FILENAME = 'voice-insights.json'

export interface VoiceInsightRecord {
  readonly ts: number
  readonly words: number
  readonly durationMs: number
  readonly appSurface: AppSurface
  readonly appName: string
}

export interface VoiceInsightBucket {
  readonly words: number
  readonly sessions: number
  readonly avgWpm: number
  readonly timeSavedSec: number
}

export interface VoiceInsightTopApp {
  readonly appName: string
  readonly appSurface: AppSurface
  readonly words: number
  readonly sessions: number
}

/** ExCom adoption reporting telemetry shape (zero PII). */
export interface VoiceInsightsTelemetrySummary {
  readonly dictationSessions: number
  readonly dictationWords: number
  readonly dictationTimeSavedSec: number
}

export interface VoiceInsightsSummary {
  readonly today: VoiceInsightBucket
  readonly last7d: VoiceInsightBucket
  readonly last30d: VoiceInsightBucket
  readonly allTime: VoiceInsightBucket
  readonly topApps: readonly VoiceInsightTopApp[]
  readonly activeStreakDays: number
  readonly telemetry: VoiceInsightsTelemetrySummary
}

export interface VoiceInsightsStoreOptions {
  readonly rootDir: string | (() => string)
  readonly enabled?: () => boolean
  readonly now?: () => number
  readonly maxRecords?: number
}

function localDayKey(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function startOfLocalDayMs(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function aggregateBucket(records: readonly VoiceInsightRecord[]): VoiceInsightBucket {
  if (records.length === 0) {
    return { words: 0, sessions: 0, avgWpm: 0, timeSavedSec: 0 }
  }
  let words = 0
  let totalDurationMs = 0
  for (const r of records) {
    words += Math.max(0, r.words)
    totalDurationMs += Math.max(0, r.durationMs)
  }
  const durationMin = totalDurationMs / 60_000
  const avgWpm = durationMin > 0 ? Math.round(words / durationMin) : 0
  const typingSec = (words / TYPING_BASELINE_WPM) * 60
  const speakingSec = totalDurationMs / 1_000
  const timeSavedSec = Math.max(0, Math.round(typingSec - speakingSec))

  return {
    words,
    sessions: records.length,
    avgWpm,
    timeSavedSec
  }
}

function computeTopApps(records: readonly VoiceInsightRecord[], limit = 5): VoiceInsightTopApp[] {
  const map = new Map<string, { appName: string; appSurface: AppSurface; words: number; sessions: number }>()
  for (const r of records) {
    const name = r.appName.trim() || 'Other'
    const key = name.toLowerCase()
    const existing = map.get(key)
    if (existing) {
      existing.words += Math.max(0, r.words)
      existing.sessions += 1
    } else {
      map.set(key, {
        appName: name,
        appSurface: r.appSurface,
        words: Math.max(0, r.words),
        sessions: 1
      })
    }
  }
  return [...map.values()]
    .sort((a, b) => b.words - a.words || b.sessions - a.sessions || a.appName.localeCompare(b.appName))
    .slice(0, limit)
}

function computeActiveStreakDays(records: readonly VoiceInsightRecord[], now: number): number {
  if (records.length === 0) return 0
  const activeDays = new Set<string>()
  for (const r of records) {
    if (r.words > 0) activeDays.add(localDayKey(r.ts))
  }
  if (activeDays.size === 0) return 0

  let cursor = startOfLocalDayMs(now)
  if (!activeDays.has(localDayKey(cursor))) {
    // Allow an ongoing streak if yesterday was active and today hasn't had a dictation yet.
    const yesterday = cursor - DAY_MS
    if (!activeDays.has(localDayKey(yesterday))) return 0
    cursor = yesterday
  }

  let streak = 0
  while (activeDays.has(localDayKey(cursor))) {
    streak += 1
    cursor -= DAY_MS
  }
  return streak
}

export function computeVoiceInsights(
  records: readonly VoiceInsightRecord[],
  now = Date.now()
): VoiceInsightsSummary {
  const valid = records.filter(
    (r) =>
      Number.isFinite(r.ts) &&
      Number.isFinite(r.words) &&
      r.words > 0 &&
      Number.isFinite(r.durationMs) &&
      r.durationMs >= 0
  )

  const todayStart = startOfLocalDayMs(now)
  const cutoff7d = now - 7 * DAY_MS
  const cutoff30d = now - 30 * DAY_MS

  const todayRecs = valid.filter((r) => r.ts >= todayStart && r.ts <= now + DAY_MS)
  const last7dRecs = valid.filter((r) => r.ts >= cutoff7d && r.ts <= now + DAY_MS)
  const last30dRecs = valid.filter((r) => r.ts >= cutoff30d && r.ts <= now + DAY_MS)

  const today = aggregateBucket(todayRecs)
  const last7d = aggregateBucket(last7dRecs)
  const last30d = aggregateBucket(last30dRecs)
  const allTime = aggregateBucket(valid)

  return {
    today,
    last7d,
    last30d,
    allTime,
    topApps: computeTopApps(last30dRecs.length > 0 ? last30dRecs : valid),
    activeStreakDays: computeActiveStreakDays(valid, now),
    telemetry: {
      dictationSessions: last30d.sessions,
      dictationWords: last30d.words,
      dictationTimeSavedSec: last30d.timeSavedSec
    }
  }
}

function sanitizeRecord(raw: unknown): VoiceInsightRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts)) return null
  if (typeof r.words !== 'number' || !Number.isFinite(r.words) || r.words <= 0) return null
  if (typeof r.durationMs !== 'number' || !Number.isFinite(r.durationMs) || r.durationMs < 0) return null
  const validSurfaces = new Set<AppSurface>(['code', 'terminal', 'chat', 'email', 'docs', 'default'])
  const surface: AppSurface =
    typeof r.appSurface === 'string' && validSurfaces.has(r.appSurface as AppSurface)
      ? (r.appSurface as AppSurface)
      : 'default'
  const appName = typeof r.appName === 'string' ? r.appName.trim().slice(0, 60) : 'Other'
  return {
    ts: Math.round(r.ts),
    words: Math.round(r.words),
    durationMs: Math.round(r.durationMs),
    appSurface: surface,
    appName: appName || 'Other'
  }
}

export function countSpokenWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/u).filter(Boolean).length
}

export class VoiceInsightsStore {
  readonly #rootDir: () => string
  readonly #enabled: () => boolean
  readonly #now: () => number
  readonly #maxRecords: number
  #cache: VoiceInsightRecord[] | null = null

  constructor(options: VoiceInsightsStoreOptions) {
    this.#rootDir = typeof options.rootDir === 'function' ? options.rootDir : () => options.rootDir as string
    this.#enabled = options.enabled ?? (() => true)
    this.#now = options.now ?? (() => Date.now())
    this.#maxRecords = Math.max(10, options.maxRecords ?? MAX_STORED_RECORDS)
  }

  async recordUtterance(input: {
    readonly ts?: number
    readonly words: number
    readonly durationMs: number
    readonly appSurface?: AppSurface
    readonly appName?: string
  }): Promise<boolean> {
    if (!this.#enabled()) return false
    const record = sanitizeRecord({
      ts: input.ts ?? this.#now(),
      words: input.words,
      durationMs: input.durationMs,
      appSurface: input.appSurface ?? 'default',
      appName: input.appName ?? 'Other'
    })
    if (!record) return false

    const records = await this.#load()
    records.push(record)
    if (records.length > this.#maxRecords) {
      records.splice(0, records.length - this.#maxRecords)
    }
    await this.#save(records)
    return true
  }

  async getSummary(now = this.#now()): Promise<VoiceInsightsSummary> {
    const records = await this.#load()
    return computeVoiceInsights(records, now)
  }

  async getTelemetrySummary(windowDays = 30, now = this.#now()): Promise<VoiceInsightsTelemetrySummary> {
    const records = await this.#load()
    const cutoff = now - Math.max(1, windowDays) * DAY_MS
    const bucket = aggregateBucket(records.filter((r) => r.ts >= cutoff && r.ts <= now + DAY_MS))
    return {
      dictationSessions: bucket.sessions,
      dictationWords: bucket.words,
      dictationTimeSavedSec: bucket.timeSavedSec
    }
  }

  async clear(): Promise<void> {
    this.#cache = []
    await this.#save([])
  }

  async #load(): Promise<VoiceInsightRecord[]> {
    if (this.#cache) return this.#cache
    const filePath = join(this.#rootDir(), INSIGHTS_FILENAME)
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        this.#cache = parsed.map(sanitizeRecord).filter((r): r is VoiceInsightRecord => r !== null)
        return this.#cache
      }
    } catch {
      /* file absent or unreadable: start fresh */
    }
    this.#cache = []
    return this.#cache
  }

  async #save(records: readonly VoiceInsightRecord[]): Promise<void> {
    const dir = this.#rootDir()
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const filePath = join(dir, INSIGHTS_FILENAME)
    const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
    await writeFile(tmpPath, JSON.stringify(records), { mode: 0o600 })
    await chmod(tmpPath, 0o600).catch(() => undefined)
    await rename(tmpPath, filePath)
  }
}
