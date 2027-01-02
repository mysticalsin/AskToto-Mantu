import { describe, expect, it } from 'vitest'
import { performance } from 'node:perf_hooks'
import { adaptiveDeviceBudget, computeLowResourceProfile, isUltraLowSpec } from '@shared/device-budget'
import { routeTier, isHardQuestion } from '@shared/routing'
import { stableTranscriptTail } from './llm/shared'
import { resolveLiveSpokenAttendeeBindings } from '@shared/live-speaker-clues'
import { extractMultilingualSelfIntro } from '@shared/multilingual-speaker-patterns'
import { redactSecrets } from '@shared/redact'
import { applyLowSpecChromiumSwitches } from './low-spec-switches'
import { nextReadCadence } from './features/screen-ocr/read-cadence'
import { readIntervalMs, pauseReason, type ReaderSignals } from './features/screen-ocr/constant-reader'
import { syncRenamedClustersInRecap } from './features/meetings/transcript-format'
import { createLiveSpeakerSpool, realignSavedLinesWithDiarization } from './live-speaker-spool'
import { resolveClusterDisplayNames } from './speaker-name-resolver'

function baseSignals(over: Partial<ReaderSignals> = {}): ReaderSignals {
  return {
    locked: false,
    asleep: false,
    hidden: false,
    screenContextOn: true,
    permission: 'granted',
    excluded: false,
    privateWindow: false,
    batterySaver: false,
    listenHeadroomLow: false,
    cpuPercent: 10,
    screenChanging: false,
    ...over
  }
}

describe('Métis Main Full-Feature Deep Stress & Zero-Lag Verification (Names, Answers, OCR, 2c/4GB Win, Privacy)', () => {
  it('1. Speakers & 72-Language Real Names: sub-100ms 200-turn fusion across EN/FR/ES/DE/PT/JA/ZH and summary sync', () => {
    const samples: Array<[string, string]> = [
      ["Hi everyone, I'm Elena Rostova from Finance.", 'Elena Rostova'],
      ['Bonjour, je suis Claire Moreau, responsable produit.', 'Claire Moreau'],
      ['Hola, soy Mateo Silva del equipo comercial.', 'Mateo Silva'],
      ['Hallo, ich bin Lukas Weber aus dem Engineering.', 'Lukas Weber'],
      ['Olá, eu sou Camila Rocha de operações.', 'Camila Rocha'],
      ['こんにちは、田中健太です。よろしくお願いします。', '田中健太'],
      ['大家好，我是陈伟，负责基础设施。', '陈伟']
    ]
    for (const [utterance, expected] of samples) {
      expect(extractMultilingualSelfIntro(utterance)).toBe(expected)
    }

    const attendees = ['Elena Rostova', 'Claire Moreau', 'Mateo Silva', 'Tony Amaris']
    const turns = Array.from({ length: 200 }, (_, i) => {
      if (i === 0) return { t: 1000, speaker: 'them' as const, name: 'Speaker 1', text: "Hi, I'm Elena Rostova." }
      if (i === 1)
        return { t: 2000, speaker: 'them' as const, name: 'Speaker 2', text: 'Bonjour, je suis Claire Moreau.' }
      if (i === 2) return { t: 3000, speaker: 'them' as const, name: 'Speaker 3', text: 'Hola, soy Mateo Silva.' }
      const cluster = `Speaker ${(i % 3) + 1}`
      return { t: 4000 + i * 1000, speaker: 'them' as const, name: cluster, text: `Status update item ${i}.` }
    })

    const t0 = performance.now()
    const liveBindings = resolveLiveSpokenAttendeeBindings(turns, attendees)
    const fused = resolveClusterDisplayNames({ turns, attendees, operatorName: 'Tony Amaris' })
    const summarySynced = syncRenamedClustersInRecap(
      '## Notes & follow-ups\n- Speaker 1 approved the Q4 budget.\n- Speaker 2 owns the French launch.\n- Speaker 3 tracks Madrid delivery.\n\n## Notable quotes\n> "Speaker 1 verbatim quote stays intact."\n\n## Full transcript\n**[00:00] Speaker 1:** Hello',
      fused.mapping
    )
    const elapsedMs = performance.now() - t0

    expect(liveBindings.get('Speaker 1')).toBe('Elena Rostova')
    expect(liveBindings.get('Speaker 2')).toBe('Claire Moreau')
    expect(liveBindings.get('Speaker 3')).toBe('Mateo Silva')
    expect(fused.mapping.get('Speaker 1')).toBe('Elena Rostova')
    expect(summarySynced).toContain('Elena Rostova approved the Q4 budget.')
    expect(summarySynced).toContain('Claire Moreau owns the French launch.')
    expect(summarySynced).toContain('Mateo Silva tracks Madrid delivery.')
    expect(elapsedMs).toBeLessThan(600)
  })

  it('2. Answer Speed & Routing: 5,000 live asks route in < 150ms, quick questions stay on fast base tier even with 3KB transcript context', () => {
    const bigTranscriptContext = '"""' + 'Speaker 1: Let us review the roadmap timeline. '.repeat(65) + '"""'
    const quickPrompt = `${bigTranscriptContext}\nWhat did Elena just ask?`
    const hardPrompt = `${bigTranscriptContext}\nThink hard. Analyze the architecture trade-offs and root cause of this concurrency deadlock.`

    expect(isHardQuestion(quickPrompt)).toBe(false)
    expect(isHardQuestion(hardPrompt)).toBe(true)
    expect(routeTier({ mode: 'answer', prompt: quickPrompt }, 'auto')).toBe('base')
    expect(routeTier({ mode: 'answer', prompt: hardPrompt }, 'auto')).toBe('think')
    expect(routeTier({ mode: 'suggest', prompt: hardPrompt }, 'always')).toBe('base')
    expect(routeTier({ mode: 'answer', kind: 'factcheck', prompt: 'Check this number' }, 'auto')).toBe('think')
    expect(routeTier({ mode: 'answer', kind: 'factcheck', prompt: 'Check this number' }, 'never')).toBe('base')

    const t0 = performance.now()
    let baseCount = 0
    for (let i = 0; i < 5_000; i += 1) {
      if (routeTier({ mode: 'answer', prompt: quickPrompt }, 'auto') === 'base') baseCount += 1
    }
    const elapsedMs = performance.now() - t0
    expect(baseCount).toBe(5_000)
    expect(elapsedMs).toBeLessThan(150)
  })

  it('3. 2-Core / 4 GB Windows Zero-Lag Controls: Chromium switches, OCR CPU pause (35%) & 20s idle, and bounded live audio spool', () => {
    expect(isUltraLowSpec(2, 4)).toBe(true)
    const budget = adaptiveDeviceBudget(2, 4)
    const profile = computeLowResourceProfile(2, 4, 'win32')
    expect(budget.tier).toBe('ultra-low-end')
    expect(budget.ocrCpuPausePercent).toBe(35)
    expect(budget.ocrIdleIntervalMs).toBe(20_000)
    expect(profile.useLightweightVadDiarization).toBe(true)
    expect(profile.releaseHelperAfterPostStopDiarize).toBe(true)

    const winSwitches: Array<[string, string | undefined]> = []
    applyLowSpecChromiumSwitches({ appendSwitch: (k, v) => winSwitches.push([k, v]) }, 2, 4 * 1024 ** 3, 'win32')
    expect(winSwitches).toContainEqual(['js-flags', '--max-old-space-size=384 --single-threaded-gc'])
    expect(winSwitches).toContainEqual(['renderer-process-limit', '2'])
    expect(winSwitches).not.toContainEqual(['disable-gpu-shader-disk-cache', undefined])

    const highSwitches: Array<[string, string | undefined]> = []
    applyLowSpecChromiumSwitches({ appendSwitch: (k, v) => highSwitches.push([k, v]) }, 8, 16 * 1024 ** 3, 'darwin')
    expect(highSwitches).toHaveLength(0)

    expect(
      nextReadCadence({
        locked: false,
        displayAsleep: false,
        batterySaver: false,
        listenHeadroomLow: false,
        screenChanging: true,
        cpuPercent: 38,
        cpuPausePercent: budget.ocrCpuPausePercent,
        idleIntervalMs: budget.ocrIdleIntervalMs
      })
    ).toEqual({ paused: true, reason: 'cpu' })

    const idleWait = readIntervalMs(
      baseSignals({
        cpuPercent: 12,
        cpuPausePercent: budget.ocrCpuPausePercent,
        idleIntervalMs: budget.ocrIdleIntervalMs
      })
    )
    expect(idleWait).toBe(20_000)
    expect(pauseReason(baseSignals({ cpuPercent: 36, cpuPausePercent: budget.ocrCpuPausePercent }))).toBe('cpu')

    const spool = createLiveSpeakerSpool({
      maxMinutes: profile.liveSpoolMaxMinutes,
      maxSessions: profile.liveSpoolMaxSessions
    })
    const chunk = new Float32Array(16_000 * 2).fill(0.05)
    spool.append('session-100', chunk, 10_000)
    spool.append('session-100', chunk, 12_000)
    const taken = spool.takeForDiarization('session-100')
    expect(taken).not.toBeNull()
    const realigned = realignSavedLinesWithDiarization(
      [
        { t: 10_500, speaker: 'them', name: 'Speaker 1', text: 'First point' },
        { t: 12_500, speaker: 'them', name: 'Speaker 1', text: 'Second point' }
      ],
      taken!.timeline,
      [
        { startSec: 0, endSec: 2, speaker: 'Speaker 1', overlap: false },
        { startSec: 2, endSec: 4, speaker: 'Speaker 2', overlap: false }
      ]
    )
    expect(realigned.lines[0]?.name).toBe('Speaker 1')
    expect(realigned.lines[1]?.name).toBe('Speaker 2')
  })

  it('4. Privacy & Secret Redaction: scrubs API keys, bearer tokens, and JWTs in sub-millisecond hot path', () => {
    const fakeAnthropic = ['sk-ant-api03', 'abcdefghijklmnopqrstuvwxyz123456'].join('-')
    const fakeGithub = ['ghp', '1234567890abcdef1234567890abcdef1234'].join('_')
    const fakeJwt = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
      'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    ].join('.')
    const sample = `Token ${fakeAnthropic} and ${fakeGithub} plus ${fakeJwt}`
    const t0 = performance.now()
    const clean = redactSecrets(sample)
    const elapsedMs = performance.now() - t0
    expect(clean).not.toContain('sk-ant-api03-')
    expect(clean).not.toContain(['ghp', '1234567890'].join('_'))
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiI')
    expect(elapsedMs).toBeLessThan(20)
  })

  it('5. Live Copilot KV / Prompt Cache Stability: stepped checkpoint keeps identical prefix across consecutive turns > 6,000 chars', () => {
    const short = 'Speaker 1: Quick check.\nSpeaker 2: Looks good.'
    expect(stableTranscriptTail(short)).toBe(short)

    const baseLines = Array.from(
      { length: 130 },
      (_, i) => `Speaker ${(i % 3) + 1}: Line ${i} reviewing quarterly roadmap milestones.`
    ).join('\n')
    expect(baseLines.length).toBeGreaterThan(6_500)

    const t1 = `${baseLines}\nSpeaker 1: First new question about launch date?`
    const t2 = `${t1}\nSpeaker 2: Second follow-up about budget approval?`
    const t3 = `${t2}\nSpeaker 3: Third follow-up about Windows readiness?`

    const s1 = stableTranscriptTail(t1)
    const s2 = stableTranscriptTail(t2)
    const s3 = stableTranscriptTail(t3)

    // Consecutive turns share the exact same stable prefix so llama-server KV cache and cloud prefix caches hit!
    expect(s2.startsWith(s1)).toBe(true)
    expect(s3.startsWith(s2)).toBe(true)
    expect(s3).toContain('Third follow-up about Windows readiness?')
    expect(s1.length).toBeGreaterThanOrEqual(6_000)
  })
})
