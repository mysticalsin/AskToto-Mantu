import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeVoiceInsights, VoiceInsightsStore, type VoiceInsightRecord } from './voice-insights'

const dirs: string[] = []
const DAY_MS = 24 * 60 * 60 * 1000

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-voice-insights-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) await rm(d, { recursive: true, force: true })
  }
})

describe('computeVoiceInsights & VoiceInsightsStore (R16)', () => {
  it('computes today / 7d / 30d / all-time WPM, time saved vs 40-WPM baseline, top apps, streak, and telemetry', () => {
    const now = new Date(2026, 11, 8, 15, 0, 0).getTime()
    const records: VoiceInsightRecord[] = [
      // Today: 120 words in 60s -> 120 WPM; typing at 40 WPM takes 180s -> saves 120s
      { ts: now - 10_000, words: 120, durationMs: 60_000, appSurface: 'email', appName: 'Outlook' },
      // Yesterday (within 7d, continues streak): 80 words in 40s -> saves 80s
      { ts: now - DAY_MS, words: 80, durationMs: 40_000, appSurface: 'chat', appName: 'Teams' },
      // 2 days ago (continues 3-day streak): 40 words in 20s -> saves 40s
      { ts: now - 2 * DAY_MS, words: 40, durationMs: 20_000, appSurface: 'email', appName: 'Outlook' },
      // 15 days ago (within 30d, outside 7d)
      { ts: now - 15 * DAY_MS, words: 200, durationMs: 100_000, appSurface: 'docs', appName: 'Notion' },
      // 45 days ago (all-time only)
      { ts: now - 45 * DAY_MS, words: 100, durationMs: 50_000, appSurface: 'code', appName: 'Cursor' }
    ]

    const summary = computeVoiceInsights(records, now)

    expect(summary.today).toEqual({ words: 120, sessions: 1, avgWpm: 120, timeSavedSec: 120 })
    expect(summary.last7d).toEqual({ words: 240, sessions: 3, avgWpm: 120, timeSavedSec: 240 })
    expect(summary.last30d).toEqual({ words: 440, sessions: 4, avgWpm: 120, timeSavedSec: 440 })
    expect(summary.allTime).toEqual({ words: 540, sessions: 5, avgWpm: 120, timeSavedSec: 540 })

    expect(summary.activeStreakDays).toBe(3)
    expect(summary.topApps[0]).toEqual({ appName: 'Notion', appSurface: 'docs', words: 200, sessions: 1 })
    expect(summary.topApps[1]).toEqual({ appName: 'Outlook', appSurface: 'email', words: 160, sessions: 2 })
    expect(summary.telemetry).toEqual({
      dictationSessions: 4,
      dictationWords: 440,
      dictationTimeSavedSec: 440
    })
  })

  it('persists records asynchronously with zero dictated text (zero PII)', async () => {
    const dir = await makeTempDir()
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime()
    const store = new VoiceInsightsStore({ rootDir: dir, now: () => now })

    await store.recordUtterance({ words: 60, durationMs: 30_000, appSurface: 'chat', appName: 'Slack' })

    const rawFile = await readFile(join(dir, 'voice-insights.json'), 'utf8')
    const parsed = JSON.parse(rawFile) as Array<Record<string, unknown>>
    expect(parsed).toHaveLength(1)
    expect(Object.keys(parsed[0]).sort()).toEqual(['appName', 'appSurface', 'durationMs', 'ts', 'words'])

    // Fresh store instance reads persisted stats
    const reloaded = new VoiceInsightsStore({ rootDir: dir, now: () => now })
    const summary = await reloaded.getSummary()
    expect(summary.today.words).toBe(60)
    expect(summary.today.avgWpm).toBe(120)
    expect(summary.today.timeSavedSec).toBe(60)
    expect(await reloaded.getTelemetrySummary(30)).toEqual({
      dictationSessions: 1,
      dictationWords: 60,
      dictationTimeSavedSec: 60
    })
  })
})
