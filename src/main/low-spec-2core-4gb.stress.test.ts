import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  adaptiveDeviceBudget,
  computeLowResourceProfile,
  isUltraLowSpec,
  listeningAsrThreads
} from '@shared/device-budget'
import { selectHardwareSpeechProfile } from '@shared/speech-hardware-tier'
import { recommendWhisperDeviceTier } from '@shared/whisper-device-tier'
import { LOCAL_MODELS, spawnProfileFor } from './llm/local-models'
import { localRuntimeIdleStopMs } from './llm/local-runtime'
import { parakeetIdleUnloadMs } from './parakeet'
import { createLiveSpeakerSpool, realignSavedLinesWithDiarization } from './live-speaker-spool'
import { attachSpeakerEmbeddingHost, type SpeakerEmbeddingHostPort } from './speaker-embedding-host'
import { SPEAKER_EMBEDDING_DIMENSIONS, SPEAKER_SAMPLE_RATE } from './speaker-embedding-protocol'
import { nmeSpectralCluster, refineDiarizationWithVBx } from './speaker-vbx'
import { resolveClusterDisplayNames } from './speaker-name-resolver'
import {
  deriveClusterRenames,
  participantsFromLines,
  syncRenamedClustersInRecap
} from './features/meetings/transcript-format'

const GIB = 1024 ** 3

function makeUnitVec(seed: number, dim = 64): Float32Array {
  const v = new Float32Array(dim)
  let s = seed >>> 0
  for (let i = 0; i < dim; i++) {
    s = (s * 1664525 + 1013904223) >>> 0
    v[i] = (s / 0xffffffff) * 2 - 1
  }
  let norm = 0
  for (let i = 0; i < dim; i++) norm += v[i] * v[i]
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < dim; i++) v[i] /= norm
  return v
}

function jitterVec(base: Float32Array, seed: number, alpha = 0.08): Float32Array {
  const noise = makeUnitVec(seed, base.length)
  const out = new Float32Array(base.length)
  let norm = 0
  for (let i = 0; i < base.length; i++) {
    out[i] = base[i] * (1 - alpha) + noise[i] * alpha
    norm += out[i] * out[i]
  }
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < out.length; i++) out[i] /= norm
  return out
}

describe('2-Core / 4 GB RAM Windows Readiness & Endurance Stress Suite', () => {
  it('enforces strict 2-core / 4 GB Windows runtime budgets across CPU, RAM, OCR, ASR, LLM, and Chromium', () => {
    expect(isUltraLowSpec(2, 4)).toBe(true)
    expect(isUltraLowSpec(2, 8)).toBe(true)
    expect(isUltraLowSpec(4, 4)).toBe(true)
    expect(isUltraLowSpec(4, 8)).toBe(false)
    expect(listeningAsrThreads(2, 4)).toBe(1)
    expect(listeningAsrThreads(4, 4)).toBe(1)

    const win2c4g = computeLowResourceProfile(2, 4, 'win32')
    const win4c8g = computeLowResourceProfile(4, 8, 'win32')
    const mac10c32g = computeLowResourceProfile(10, 32, 'darwin')

    expect(win2c4g.tier).toBe('ultra-low-end')
    expect(win2c4g.ultraLowSpec).toBe(true)
    expect(win2c4g.asrThreads).toBe(1)
    expect(win2c4g.diarizationNumThreads).toBe(1)
    expect(win2c4g.diarizationMaxSubWindows).toBe(32)
    expect(win2c4g.useLightweightVadDiarization).toBe(true)
    expect(win2c4g.releaseHelperAfterPostStopDiarize).toBe(true)
    expect(win2c4g.speakerHelperIdleMs).toBeLessThanOrEqual(15_000)
    expect(win2c4g.parakeetHelperIdleMs).toBeLessThanOrEqual(15_000)
    expect(win2c4g.localRuntimeIdleStopMs).toBe(2 * 60_000)
    const win4c4g = computeLowResourceProfile(4, 4, 'win32')
    expect(win4c4g.tier).toBe('ultra-low-end')
    expect(win4c4g.parakeetHelperIdleMs).toBe(15_000)
    expect(win4c4g.localRuntimeIdleStopMs).toBe(2 * 60_000)
    expect(parakeetIdleUnloadMs(4, 4 * GIB, 'win32')).toBe(15_000)
    expect(parakeetIdleUnloadMs(4, 8 * GIB, 'win32')).toBe(90_000)
    expect(localRuntimeIdleStopMs(4, 4 * GIB, 'win32')).toBe(2 * 60_000)
    expect(localRuntimeIdleStopMs(4, 8 * GIB, 'win32')).toBe(5 * 60_000)
    expect(localRuntimeIdleStopMs(10, 32 * GIB, 'darwin')).toBe(15 * 60_000)
    expect(win2c4g.liveSpoolMaxMinutes).toBe(8)
    expect(win2c4g.liveSpoolMaxSessions).toBe(1)
    expect(win2c4g.v8MaxOldSpaceMb).toBe(384)
    expect(win2c4g.chromiumDiskCacheBytes).toBe(32 * 1024 * 1024)
    expect(win2c4g.chromiumMediaCacheBytes).toBe(16 * 1024 * 1024)
    expect(win2c4g.chromiumRendererProcessLimit).toBe(2)
    expect(win2c4g.disableGpuShaderDiskCache).toBe(false)

    // Adaptive OCR budget scales down cleanly on 2-core / 4 GB
    const ultraBudget = adaptiveDeviceBudget(2, 4)
    expect(ultraBudget.tier).toBe('ultra-low-end')
    expect(ultraBudget.asrThreads).toBe(1)
    // 11 and 12 px text on a 1920 px screen is lost at any smaller edge (measured with on-device OCR).
    expect(ultraBudget.ocrInteractiveEdge).toBe(1920)
    expect(ultraBudget.ocrIdleIntervalMs).toBe(20_000)
    expect(ultraBudget.ocrCpuPausePercent).toBe(35)

    // Monotonicity across hardware classes
    expect(win2c4g.liveSpoolMaxMinutes).toBeLessThan(win4c8g.liveSpoolMaxMinutes)
    expect(win4c8g.liveSpoolMaxMinutes).toBeLessThan(mac10c32g.liveSpoolMaxMinutes)
    expect(win2c4g.diarizationMaxSubWindows).toBeLessThan(win4c8g.diarizationMaxSubWindows)
    expect(win4c8g.diarizationMaxSubWindows).toBeLessThan(mac10c32g.diarizationMaxSubWindows)

    // Speech & Local LLM gates stay strictly safe on 2-core / 4 GB Windows (1.2 GB free RAM)
    const winSpecs = {
      totalMemoryBytes: 4 * GIB,
      availableMemoryBytes: 1.2 * GIB,
      cpuCores: 2,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 10 * GIB
    }
    const speech = selectHardwareSpeechProfile(winSpecs)
    expect(speech.hardwareClass).toBe('very-low-end')
    expect(speech.asrThreads).toBe(1)
    expect(speech.whisperTier.tierId).toBe('whisper-base')
    expect(speech.voxtral.eligible).toBe(false)
    expect(recommendWhisperDeviceTier(winSpecs).tierId).toBe('whisper-base')
    // Integrated Windows GPU offload MUST stay off (gpuLayers === 0) on 4 GB RAM
    expect(spawnProfileFor(LOCAL_MODELS[0], 4, 1.2).gpuLayers).toBe(0)
  })

  it('bounds in-RAM live audio spool to <= 15.36 MB Int16 under a 60-minute flood on 4 GB profile', () => {
    const hw = computeLowResourceProfile(2, 4, 'win32')
    const spool = createLiveSpeakerSpool({
      maxMinutes: hw.liveSpoolMaxMinutes,
      maxSessions: hw.liveSpoolMaxSessions
    })
    const oneSecChunk = new Float32Array(SPEAKER_SAMPLE_RATE)
    for (let i = 0; i < oneSecChunk.length; i += 64) oneSecChunk[i] = 0.25

    // Flood 60 full minutes (3,600 1s chunks) into session-1
    for (let sec = 0; sec < 3600; sec++) {
      spool.append('session-1', oneSecChunk, 1_700_000_000_000 + sec * 1000)
    }
    const maxAllowedSamples = hw.liveSpoolMaxMinutes * 60 * SPEAKER_SAMPLE_RATE
    expect(spool.sizeSamples('session-1')).toBe(maxAllowedSamples)
    // Int16 footprint is strictly 2 bytes/sample = 15.36 MB max
    expect(spool.sizeSamples('session-1') * 2).toBeLessThanOrEqual(16 * 1024 * 1024)

    // Starting a second session on 4 GB profile evicts session-1 immediately (maxSessions === 1)
    for (let sec = 0; sec < 10; sec++) {
      spool.append('session-2', oneSecChunk, 1_700_004_000_000 + sec * 1000)
    }
    expect(spool.sizeSamples('session-1')).toBe(0)
    expect(spool.sizeSamples('session-2')).toBe(10 * SPEAKER_SAMPLE_RATE)

    // Taking audio for post-stop diarization immediately zeroes RAM retention
    const taken = spool.takeForDiarization('session-2')
    expect(taken).not.toBeNull()
    expect(spool.sizeSamples('session-2')).toBe(0)
  })

  it('uses zero-PyAnnote Energy-VAD + CAM++ on 4 GB profile (never initializes OfflineSpeakerDiarization) and caps sub-windows at 32', async () => {
    let pyAnnoteInitialized = false
    let embedCalls = 0
    let listener: ((ev: unknown) => void) | null = null
    let resolvePosted!: (msg: { type?: string; segments?: unknown[] }) => void
    const postedPromise = new Promise<{ type?: string; segments?: unknown[] }>((resolve) => {
      resolvePosted = resolve
    })
    const port: SpeakerEmbeddingHostPort = {
      on: (_ev, fn) => {
        listener = fn
      },
      postMessage: (msg) => {
        resolvePosted(msg as { type?: string; segments?: unknown[] })
      }
    }

    const fakeNative = () => ({
      OfflineSpeakerDiarization: class {
        constructor() {
          pyAnnoteInitialized = true
        }
        process(): Array<{ start: number; end: number; speaker: number }> {
          return []
        }
      },
      SpeakerEmbeddingExtractor: class {
        createStream() {
          return {
            acceptWaveform: () => {},
            free: () => {}
          }
        }
        compute(): Float32Array {
          embedCalls++
          return new Float32Array(SPEAKER_EMBEDDING_DIMENSIONS).fill(0.05)
        }
      }
    })

    attachSpeakerEmbeddingHost(port, { loadSherpa: fakeNative })
    const tmpDir = mkdtempSync(join(tmpdir(), 'metis-4gb-host-'))
    const segPath = join(tmpDir, 'seg.onnx')
    const embPath = join(tmpDir, 'emb.onnx')
    writeFileSync(segPath, 'stub')
    writeFileSync(embPath, 'stub')
    try {
      // Synthesize 18 alternating 4.5s speech bursts + 0.6s pauses (92s total) to exercise Energy-VAD + budget cap
      const totalSec = 95
      const pcm = new Float32Array(SPEAKER_SAMPLE_RATE * totalSec)
      for (let burst = 0; burst < 18; burst++) {
        const startS = Math.floor(burst * 5.1 * SPEAKER_SAMPLE_RATE)
        const endS = Math.floor((burst * 5.1 + 4.5) * SPEAKER_SAMPLE_RATE)
        for (let i = startS; i < endS && i < pcm.length; i++) {
          pcm[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / SPEAKER_SAMPLE_RATE)
        }
      }
      listener!({
        data: {
          type: 'diarize',
          id: 'low-ram-1',
          segmentationModel: segPath,
          embeddingModel: embPath,
          pcm: pcm.buffer,
          maxSubWindows: 32,
          lightweightVadOnly: true
        }
      })
      const posted = await postedPromise

      expect(posted?.type).toBe('result')
      // Critical 4 GB RAM invariant: OfflineSpeakerDiarization (~970 MB C++ arena) MUST NEVER be instantiated!
      expect(pyAnnoteInitialized).toBe(false)
      expect(embedCalls).toBeGreaterThanOrEqual(18)
      expect(embedCalls).toBeLessThanOrEqual(32)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('survives 25 consecutive full multilingual meeting cycles with bounded heap and 100% speaker accuracy', () => {
    const spk1 = makeUnitVec(101)
    const spk2 = makeUnitVec(202)
    const spk3 = makeUnitVec(303)
    const tStart = performance.now()
    const heapBefore = process.memoryUsage().heapUsed

    const multilingualScenarios = [
      {
        attendees: ['Sarah Chen', 'David Park', 'Raj Patel'],
        t1: "hi everyone i'm sarah chen, let's review the release.",
        t2: 'Thanks David, over to you on backend readiness.',
        t3: 'All benchmarks are green.'
      },
      {
        attendees: ['Hannah Richter', 'Lukas Weber', 'Stefan Klein'],
        t1: 'Hallo zusammen, ich bin Hannah. Wir starten das Review.',
        t2: 'Danke Lukas, du bist dran mit der Infrastruktur.',
        t3: 'Die Latenz bleibt stabil unter zehn Millisekunden.'
      },
      {
        attendees: ['鈴木花子', '佐藤健二', '高橋太郎'],
        t1: 'こんにちは、鈴木です。本日のアジェンダを確認します。',
        t2: 'ありがとう、佐藤さん、お願いします。',
        t3: 'サーバーの応答時間は安定しています。'
      },
      {
        attendees: ['Marek Kowalski', 'Anna Nowak', 'Piotr Zieliński'],
        t1: 'Cześć wszystkim, jestem Marek. Zaczynamy spotkanie.',
        t2: 'Aniu, twoja kolej na podsumowanie.',
        t3: 'Wszystkie testy na Windows przeszły pomyślnie.'
      },
      {
        attendees: ['Claire Martin', 'Marc Laurent', 'Sophie Bernard'],
        t1: 'Bonjour à tous, je suis Claire.',
        t2: 'Merci Marc, à toi sur les performances.',
        t3: 'La mémoire reste sous 384 Mo sur Windows.'
      }
    ]

    for (let cycle = 0; cycle < 25; cycle++) {
      const scenario = multilingualScenarios[cycle % multilingualScenarios.length]
      // 18 pure speech frames across 3 speakers + 1 short outlier frame (tests NME-SC + VBx HMM)
      const segs = []
      const vecs: Float32Array[] = []
      for (let i = 0; i < 6; i++) {
        const v1 = jitterVec(spk1, 1000 + cycle * 100 + i)
        const v2 = jitterVec(spk2, 2000 + cycle * 100 + i)
        const v3 = jitterVec(spk3, 3000 + cycle * 100 + i)
        vecs.push(v1, v2, v3)
        segs.push(
          { startSec: i * 9, endSec: i * 9 + 2.5, speaker: 'Speaker 1', overlap: false, embedding: v1 },
          { startSec: i * 9 + 3, endSec: i * 9 + 5.5, speaker: 'Speaker 2', overlap: false, embedding: v2 },
          { startSec: i * 9 + 6, endSec: i * 9 + 8.5, speaker: 'Speaker 3', overlap: false, embedding: v3 }
        )
      }
      const nme = nmeSpectralCluster(vecs, 8)
      expect(nme.speakerCount).toBe(3)
      const vbx = refineDiarizationWithVBx(segs)
      expect(vbx.speakerCount).toBe(3)

      // Spool realignment + 72-language name resolution + summary & participants sync
      const t0 = 1_796_050_000_000 + cycle * 60_000
      const timeline = [
        { startSec: 0, endSec: 2.5, capturedAtMs: t0, durationMs: 2500 },
        { startSec: 3, endSec: 5.5, capturedAtMs: t0 + 3000, durationMs: 2500 },
        { startSec: 6, endSec: 8.5, capturedAtMs: t0 + 6000, durationMs: 2500 }
      ]
      const rawLines = [
        { speaker: 'them' as const, name: 'Speaker 1', text: `${scenario.t1} ${scenario.t2}`, t: t0 + 200 },
        { speaker: 'them' as const, name: 'Speaker 2', text: scenario.t3, t: t0 + 3200 },
        { speaker: 'them' as const, name: 'Speaker 3', text: 'Confirmed and signed off.', t: t0 + 6200 }
      ]
      const realigned = realignSavedLinesWithDiarization(rawLines, timeline, vbx.segments)
      const resolved = resolveClusterDisplayNames({
        turns: realigned.lines,
        attendees: scenario.attendees,
        callMatched: true
      })
      expect(resolved.mapping.get('Speaker 1')).toBe(scenario.attendees[0])
      expect(resolved.mapping.get('Speaker 2')).toBe(scenario.attendees[1])
      expect(resolved.mapping.get('Speaker 3')).toBe(scenario.attendees[2])

      const namedLines = realigned.lines.map((l) => ({
        ...l,
        name: (l.name && resolved.mapping.get(l.name)) || l.name
      }))
      const participants = participantsFromLines(namedLines)
      expect(participants).toEqual(scenario.attendees.map((a) => `Them (${a})`))

      const renames = deriveClusterRenames(realigned.lines, namedLines)
      const synced = syncRenamedClustersInRecap(
        '## Notes & follow-ups\n\n## Action items\n- Speaker 1: share update.\n\n## Full transcript\n',
        renames
      )
      expect(synced).toContain(`- ${scenario.attendees[0]}: share update.`)
    }

    const elapsedMs = performance.now() - tStart
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024)
    expect(elapsedMs).toBeLessThan(5_000)
    expect(heapDeltaMb).toBeLessThan(64)
  })

  it('wires Electron/Chromium low-RAM startup flags and post-stop helper release in main/index.ts', () => {
    const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    const switchesSrc = readFileSync(join(__dirname, 'low-spec-switches.ts'), 'utf8')
    const refineSrc = readFileSync(join(__dirname, 'speaker-post-stop-refine.ts'), 'utf8')
    expect(indexSrc).toContain('applyLowSpecChromiumSwitches(app.commandLine)')
    expect(indexSrc).toContain('refineLiveSavedSpeakersWithPyAnnoteWithDeps')
    expect(switchesSrc).toContain("appendSwitch('js-flags', `--max-old-space-size=${hw.v8MaxOldSpaceMb}`)")
    expect(switchesSrc).toContain("appendSwitch('disk-cache-size'")
    expect(switchesSrc).toContain("appendSwitch('media-cache-size'")
    expect(switchesSrc).toContain("appendSwitch('renderer-process-limit'")
    expect(switchesSrc).toContain("appendSwitch('disable-gpu-shader-disk-cache')")
    expect(refineSrc).toContain('if (hw.releaseHelperAfterPostStopDiarize')
    expect(refineSrc).toContain('await deps.releaseSpeakerEmbedding')
  })
})
