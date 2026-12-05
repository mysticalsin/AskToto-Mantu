import { describe, expect, it } from 'vitest'
import { afterMeetingCoachEnabled, coachPathModel } from './after-meeting-coach'
import { existingRulesForQuestion, existingRulesForShadow } from './intervention-flow'
import { meetingMicTrackConstraints } from './listen-audio-recovery'
import { createListenTranscriptPipeline } from './listen-transcript-pipeline'
import { rememberVoice } from './speaker-voice-memory'

describe('Métis Renderer Zero-Lag & Feature Stress (Mic Constraints, Speaker Reset, Coach, Proactive)', () => {
  it('1. Voice & Mic: respects Win32 ideal vs macOS exact mic constraints without OverconstrainedError', () => {
    const winConstraints = meetingMicTrackConstraints(true)
    const macConstraints = meetingMicTrackConstraints(false)
    expect(winConstraints.channelCount).toEqual({ ideal: 1 })
    expect(macConstraints.channelCount).toBe(1)
  })

  it('2. Cross-Session Speaker Name Isolation: a new transcript pipeline never inherits speaker names from a previous meeting', () => {
    rememberVoice('Speaker 2', 'Leaked Prior Person')
    const lines: Array<{ t: number; speaker: 'them' | 'you'; text: string; name?: string }> = []
    const host: Record<string, unknown> = {
      linesRef: { current: lines },
      setLines: (next: typeof lines) => {
        lines.splice(0, lines.length, ...next)
        host.linesRef = { current: lines }
      },
      themRunRef: { current: '' },
      repeatRunRef: { current: { key: '', speaker: '', count: 0 } },
      provisionalRef: { current: null },
      onQRef: { current: undefined },
      cloudSttFinalizingRef: { current: false },
      cloudSegmentLinesRef: { current: new Map() },
      sessionStartedAtRef: { current: 1_000 },
      liveNow: () => true
    }
    const pipeline = createListenTranscriptPipeline(() => host)
    const ts = pipeline.commitLine('Good morning everyone.', 'them', 'Speaker 2')
    expect(ts).not.toBeNull()
    expect(lines.find((l) => l.t === ts)?.name).toBe('Speaker 2')
  })

  it('3. Coach & Proactive Interventions: never routes coach to slow Opus, respects cooldown and streaming preemption', () => {
    expect(afterMeetingCoachEnabled({ provider: 'local', providerReady: true })).toBe(false)
    expect(
      afterMeetingCoachEnabled({
        provider: 'anthropic',
        providerReady: true,
        providerModels: { anthropic: 'claude-haiku-4-5' }
      })
    ).toBe(true)
    expect(coachPathModel('anthropic', { anthropic: 'claude-opus-4-6' })).not.toMatch(/opus/i)

    const readySettings = { autoSuggest: true, providerReady: true, instantSuggestions: true, suggestEverySec: 8 }
    expect(
      existingRulesForQuestion({ settings: readySettings, streaming: false, nowMs: 20_000, lastSuggestAtMs: 10_000 })
        .shouldGenerate
    ).toBe(true)
    expect(
      existingRulesForQuestion({ settings: readySettings, streaming: true, nowMs: 20_000, lastSuggestAtMs: 10_000 })
        .reason
    ).toBe('streaming')
    expect(
      existingRulesForQuestion({ settings: readySettings, streaming: false, nowMs: 15_000, lastSuggestAtMs: 10_000 })
        .reason
    ).toBe('cooldown')

    expect(
      existingRulesForShadow({
        listening: true,
        settings: readySettings,
        lastSpeaker: 'them',
        lineCount: 5,
        watermark: { lineCount: 4, at: 10_000 },
        nowMs: 20_000,
        anyStreaming: false
      }).shouldGenerate
    ).toBe(true)
    expect(
      existingRulesForShadow({
        listening: true,
        settings: readySettings,
        lastSpeaker: 'you',
        lineCount: 5,
        watermark: { lineCount: 4, at: 10_000 },
        nowMs: 20_000,
        anyStreaming: false
      }).reason
    ).toBe('last-speaker-not-them')
  })
})
