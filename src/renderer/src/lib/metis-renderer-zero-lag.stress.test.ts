import { describe, expect, it } from 'vitest'
import { performance } from 'node:perf_hooks'
import { appendSpokenText, downsampleTo16kMono, BAR_SPEAK_MAX_SAMPLES } from './bar-speak-to-write'
import { afterMeetingCoachEnabled, coachPathModel } from './after-meeting-coach'
import { existingRulesForQuestion, existingRulesForShadow } from './intervention-flow'
import { meetingMicTrackConstraints } from './listen-audio-recovery'
import { createListenTranscriptPipeline } from './listen-transcript-pipeline'
import { rememberVoice } from './speaker-voice-memory'
import {
  ORB_FPS_MAX,
  REST_ORB_FPS_IDLE,
  REST_ORB_FPS_ULTRA_LOW,
  isUltraLowSpecOrbHardware,
  jarvisLoopFps,
  orbFrameBudget
} from './decorative-frame-loop'

describe('Métis Renderer Zero-Lag & Feature Stress (Voice Dictation, Speaker Reset, Coach, Proactive)', () => {
  it('1. Voice & Dictation: downsamples 30s 48kHz audio to 16kHz cleanly and respects Win32 vs macOS mic constraints', () => {
    const raw48k = new Float32Array(48_000 * 30)
    for (let i = 0; i < raw48k.length; i += 1) {
      raw48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.25
    }
    const t0 = performance.now()
    const pcm16k = downsampleTo16kMono(raw48k, 48_000)
    const elapsedMs = performance.now() - t0

    expect(pcm16k.length).toBe(BAR_SPEAK_MAX_SAMPLES)
    expect(elapsedMs).toBeLessThan(150)
    expect(appendSpokenText('Check budget', 'for Q4 launch')).toBe('Check budget for Q4 launch')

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

  it('3. Coach & Proactive Interventions: never picks slow Opus for the coach by itself, respects cooldown and streaming preemption', () => {
    expect(afterMeetingCoachEnabled({ provider: 'local', providerReady: true })).toBe(false)
    expect(
      afterMeetingCoachEnabled({
        provider: 'anthropic',
        providerReady: true,
        providerModels: { anthropic: 'claude-haiku-4-5' }
      })
    ).toBe(true)
    expect(coachPathModel('anthropic')).not.toMatch(/opus/i)
    // A model a person picked wins.
    expect(coachPathModel('anthropic', { anthropic: 'claude-opus-4-6' })).toBe('claude-opus-4-6')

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

  it('4. Adaptive Orb Cadence: 60 fps on standard/fast machines & active states, 15 fps resting on 2-core / <= 4 GB laptops', () => {
    expect(isUltraLowSpecOrbHardware({ hardwareConcurrency: 2, deviceMemory: 4 })).toBe(true)
    expect(isUltraLowSpecOrbHardware({ hardwareConcurrency: 8, deviceMemory: 16 })).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false })).toBe(REST_ORB_FPS_IDLE)
    expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: true })).toBe(REST_ORB_FPS_ULTRA_LOW)
    expect(orbFrameBudget({ resting: false, engaged: false, lowSpecHardware: true })).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('idle', undefined, false)).toBe(REST_ORB_FPS_IDLE)
    expect(jarvisLoopFps('idle', undefined, true)).toBe(REST_ORB_FPS_ULTRA_LOW)
    expect(jarvisLoopFps('thinking', undefined, true)).toBe(ORB_FPS_MAX)
  })
})
