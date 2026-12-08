import { useEffect, useState } from 'react'
import { Clock, Flame, Gauge, Sparkles } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { EMPTY_VOICE_INSIGHTS, type VoiceInsightsSummaryView } from '@shared/dictation-resonant'
import { totoMembers } from '../../components/voice/use-bridge-state'

export type VoiceInsightsPeriod = 'today' | 'last7d' | 'last30d'

interface ResonantBridge {
  getVoiceInsights(): Promise<VoiceInsightsSummaryView>
}

const PERIOD_LABELS: ReadonlyArray<readonly [VoiceInsightsPeriod, string]> = [
  ['today', 'Today'],
  ['last7d', '7d'],
  ['last30d', '30d']
]

function resonantBridge(): ResonantBridge | null {
  const bridge = totoMembers().dictationResonant as ResonantBridge | undefined
  return bridge && typeof bridge.getVoiceInsights === 'function' ? bridge : null
}

export function formatTimeSaved(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds))
  if (safe < 60) return `${safe}s`
  const mins = Math.floor(safe / 60)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`
}

export interface VoiceInsightsStripProps {
  readonly settings: PublicSettings
  /** Optional injected initial summary (for tests or pre-hydrated views). */
  readonly initialSummary?: VoiceInsightsSummaryView
}

/**
 * R16: Personal Voice Insights Strip.
 * Compact zero-PII productivity card (WPM, time saved vs 40-WPM typing baseline, sessions, top apps)
 * styled strictly with `tokens.css` custom properties (zero raw hex literals, zero em dashes).
 */
export function VoiceInsightsStrip({ settings, initialSummary }: VoiceInsightsStripProps): JSX.Element | null {
  const enabled = settings.voiceActions?.dictation?.voiceInsights !== false
  const [period, setPeriod] = useState<VoiceInsightsPeriod>('last7d')
  const [summary, setSummary] = useState<VoiceInsightsSummaryView>(initialSummary ?? EMPTY_VOICE_INSIGHTS)

  useEffect(() => {
    if (!enabled || initialSummary) return
    const bridge = resonantBridge()
    if (!bridge) return
    let cancelled = false
    void bridge
      .getVoiceInsights()
      .then((next) => {
        if (!cancelled && next) setSummary(next)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [enabled, initialSummary])

  if (!enabled) return null

  const bucket = summary[period]
  const hasActivity = summary.allTime.sessions > 0

  return (
    <section
      aria-label="Personal voice insights"
      data-testid="voice-insights-strip"
      className="flex min-w-0 flex-col gap-2.5 rounded-[var(--cl-radius)] border border-[var(--cl-border)] bg-[var(--color-chip-wash-quiet)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
          <Sparkles size={13} aria-hidden className="text-[color:var(--color-accent-text)]" />
          <span>Voice insights</span>
          {summary.activeStreakDays > 0 && (
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-accent-text)]">
              <Flame size={10} aria-hidden />
              {summary.activeStreakDays}d streak
            </span>
          )}
        </div>
        <div role="tablist" aria-label="Insights period" className="flex items-center gap-1">
          {PERIOD_LABELS.map(([key, label]) => {
            const active = period === key
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPeriod(key)}
                className={[
                  'no-drag cl-focus rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-[var(--color-accent-soft)] text-[color:var(--color-accent-text)]'
                    : 'text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
                ].join(' ')}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="flex min-w-0 flex-col gap-0.5 rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2.5 py-2">
          <span className="flex items-center gap-1 text-[10px] text-[color:var(--cl-muted-foreground)]">
            <Gauge size={11} aria-hidden />
            Pace
          </span>
          <span className="text-[15px] font-semibold tabular-nums text-[color:var(--cl-foreground)]">
            {bucket.avgWpm > 0 ? `${bucket.avgWpm} WPM` : '0 WPM'}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5 rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2.5 py-2">
          <span className="flex items-center gap-1 text-[10px] text-[color:var(--cl-muted-foreground)]">
            <Clock size={11} aria-hidden />
            Time saved
          </span>
          <span className="text-[15px] font-semibold tabular-nums text-[color:var(--color-success)]">
            {formatTimeSaved(bucket.timeSavedSec)}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5 rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2.5 py-2">
          <span className="text-[10px] text-[color:var(--cl-muted-foreground)]">Sessions</span>
          <span className="text-[15px] font-semibold tabular-nums text-[color:var(--cl-foreground)]">
            {bucket.sessions}
            <span className="ml-1 text-[10px] font-normal text-[color:var(--cl-muted-foreground)]">
              ({bucket.words}w)
            </span>
          </span>
        </div>
      </div>

      {summary.topApps.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">Top apps:</span>
          {summary.topApps.slice(0, 4).map((app) => (
            <span
              key={app.appName}
              className="rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] text-[color:var(--cl-foreground)]"
            >
              {app.appName} · {app.words}w
            </span>
          ))}
        </div>
      ) : (
        !hasActivity && (
          <p className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
            Start dictating to track pace, time saved vs 40 WPM typing, and top apps locally.
          </p>
        )
      )}
    </section>
  )
}
