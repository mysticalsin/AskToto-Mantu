import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { adaptiveDeviceBudget } from '@shared/device-budget'
import { recommendWhisperDeviceTier } from '@shared/whisper-device-tier'
import { selectHardwareSpeechProfile } from '@shared/speech-hardware-tier'
import { LiveScreenIntelligence } from './features/screen-intelligence'
import { buildOkfPayloadFromBrain } from './brain/okf-daily-organizer'

describe('Runtime stress & low-end vs high-end adaptive verification', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('scales cleanly from very low-end (4c/8GB -> superwhisper/s1-mini, 2 threads) to high-end (10c/32GB -> whisper-turbo, 4 threads)', () => {
    const lowBudget = adaptiveDeviceBudget(4, 8)
    const midBudget = adaptiveDeviceBudget(8, 16)
    const highBudget = adaptiveDeviceBudget(10, 32)

    expect(lowBudget.tier).toBe('low-end')
    expect(lowBudget.asrThreads).toBe(2)
    expect(lowBudget.ocrCpuPausePercent).toBeLessThan(midBudget.ocrCpuPausePercent)
    expect(lowBudget.ocrInteractiveEdge).toBe(1920)

    expect(midBudget.tier).toBe('mid-range')
    expect(highBudget.tier).toBe('high-end')
    expect(highBudget.asrThreads).toBe(4)

    const GIB = 1024 ** 3
    const lowSpecs = {
      totalMemoryBytes: 8 * GIB,
      availableMemoryBytes: 2.5 * GIB,
      cpuCores: 4,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 20 * GIB
    }
    const highSpecs = {
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 14 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 50 * GIB
    }

    const lowSpeech = selectHardwareSpeechProfile(lowSpecs)
    expect(lowSpeech.hardwareClass).toBe('very-low-end')
    expect(lowSpeech.s1MiniDefaultActive).toBe(true)
    expect(lowSpeech.speechCleanupModel).toBe('superwhisper/s1-mini')

    const lowWhisper = recommendWhisperDeviceTier(lowSpecs)
    expect(lowWhisper.tierId).toBe('whisper-base')

    const highWhisper = recommendWhisperDeviceTier(highSpecs)
    expect(highWhisper.tierId).toBe('whisper-turbo')
  })

  it('stress-tests 500 Live Screen Intelligence observations with privacy gates & SQLite ring under 2s', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-stress-screen-'))
    dirs.push(dir)
    const intel = new LiveScreenIntelligence({ store: { dbPath: join(dir, 'screen-intel.sqlite') } })
    const t0 = performance.now()
    let blockedCount = 0
    for (let i = 0; i < 500; i += 1) {
      const sensitive = i % 10 === 0
      const res = intel.observe({
        timestamp: 1_700_000_000_000 + i * 1000,
        appId: sensitive ? 'com.1password.1password' : 'com.microsoft.VSCode',
        appName: sensitive ? '1Password' : 'VS Code',
        windowTitle: sensitive ? '1Password - Personal' : `host.ts - Metis (${i})`,
        visualHash: `hash-${i}`,
        ocrLines: sensitive ? ['Master Password Vault'] : [`Line ${i}: Quarterly Revenue EUR ${i}M`],
        privateViewOn: false
      })
      if (res === null) blockedCount += 1
    }
    const elapsedMs = performance.now() - t0
    expect(blockedCount).toBe(50)
    expect(elapsedMs).toBeLessThan(2000)
    const recent = intel.deltas.recentDeltas(20)
    expect(JSON.stringify(recent)).not.toContain('Master Password')
    intel.close()
  })

  it('stress-tests 500-meeting OKF cross-meeting knowledge graph build in under 250ms', () => {
    const meetings = Array.from({ length: 500 }, (_, i) => ({
      source_file: `meeting-${i}.md`,
      title24: `Account Sync ${i}`,
      date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      account: { name: `Account-${i % 20}` },
      deal: { name: `Deal-${i % 25}` },
      people: [{ name: `Owner-${i % 15}`, role: 'Lead' }],
      topics: [`Topic-${i % 12}`],
      decisions: [`Approved phase ${i}`]
    }))
    const t0 = performance.now()
    const payload = buildOkfPayloadFromBrain({ meetings } as never)
    const elapsedMs = performance.now() - t0
    expect(payload.meetings.length).toBe(500)
    expect(payload.meetings.some((m) => m.relatedMeetings.length > 0)).toBe(true)
    expect(elapsedMs).toBeLessThan(250)
  })

  it.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64')(
    'stress-tests 25 consecutive 1920x1247 zero-copy CGImage OCR reads with bounded buffer memory',
    () => {
      const req = createRequire(import.meta.url)
      const addon = req('../../native/ocr-core/prebuilt/ocr-core.darwin-arm64.node')
      const w = 1920
      const h = 1247
      const buf = Buffer.alloc(w * h * 4, 235)
      addon.ocrRead(buf, w, h, 'fast')
      const baselineBytes = addon.bufferBytes()
      const times: number[] = []
      for (let i = 0; i < 25; i += 1) {
        buf[i * 4] = (buf[i * 4] + 1) & 255
        const t0 = performance.now()
        const out = addon.ocrRead(buf, w, h, 'fast')
        times.push(performance.now() - t0)
        expect(out.ok).toBe(true)
      }
      const sorted = [...times].sort((a, b) => a - b)
      const p95 = sorted[Math.floor(sorted.length * 0.95)]
      // Idle Apple Silicon sits ~18-25ms; allow up to 150ms under heavy parallel CI runner load while enforcing zero-copy memory bounds.
      expect(p95).toBeLessThan(150)
      expect(addon.bufferBytes()).toBeLessThanOrEqual(baselineBytes)
    }
  )
})
