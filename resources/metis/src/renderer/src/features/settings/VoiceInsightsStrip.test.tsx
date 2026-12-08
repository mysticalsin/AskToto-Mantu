import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import type { VoiceInsightsSummaryView } from '@shared/dictation-resonant'
import { VoiceInsightsStrip, formatTimeSaved } from './VoiceInsightsStrip'

function makeSettings(voiceInsights = true): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    voiceActions: {
      ...DEFAULT_SETTINGS.voiceActions,
      dictation: {
        ...DEFAULT_SETTINGS.voiceActions.dictation,
        voiceInsights
      }
    }
  })
}

describe('VoiceInsightsStrip (R16)', () => {
  it('formats durations cleanly without em dashes', () => {
    expect(formatTimeSaved(0)).toBe('0s')
    expect(formatTimeSaved(45)).toBe('45s')
    expect(formatTimeSaved(185)).toBe('3m')
    expect(formatTimeSaved(3_900)).toBe('1h 5m')
    expect(formatTimeSaved(7_200)).toBe('2h')
  })

  it('renders WPM, time saved, sessions, streak, and top apps cleanly', () => {
    const summary: VoiceInsightsSummaryView = {
      today: { words: 120, sessions: 2, avgWpm: 118, timeSavedSec: 120 },
      last7d: { words: 840, sessions: 12, avgWpm: 124, timeSavedSec: 900 },
      last30d: { words: 2400, sessions: 35, avgWpm: 122, timeSavedSec: 2700 },
      allTime: { words: 2400, sessions: 35, avgWpm: 122, timeSavedSec: 2700 },
      topApps: [
        { appName: 'Outlook', appSurface: 'email', words: 1100, sessions: 15 },
        { appName: 'Teams', appSurface: 'chat', words: 800, sessions: 12 }
      ],
      activeStreakDays: 4,
      telemetry: { dictationSessions: 35, dictationWords: 2400, dictationTimeSavedSec: 2700 }
    }

    const html = renderToStaticMarkup(<VoiceInsightsStrip settings={makeSettings(true)} initialSummary={summary} />)
    expect(html).toContain('Voice insights')
    expect(html).toContain('124 WPM')
    expect(html).toContain('15m')
    expect(html).toContain('12')
    expect(html).toContain('4d streak')
    expect(html).toContain('Outlook')
    expect(html).toContain('Teams')
    expect(html).not.toContain('\u2014')
  })

  it('renders nothing when voiceInsights is turned off', () => {
    const html = renderToStaticMarkup(<VoiceInsightsStrip settings={makeSettings(false)} />)
    expect(html).toBe('')
  })
})
