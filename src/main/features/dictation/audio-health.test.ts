import { describe, expect, it } from 'vitest'
import { AudioHealthMonitor, shouldSwitchAwayFromBuiltInMic } from './audio-health'

function sineFrame(length: number, amplitude: number, freqHz = 440, sampleRate = 16_000): Float32Array {
  const buf = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate)
  }
  return buf
}

describe('AudioHealthMonitor (R9)', () => {
  it('detects clipping when truePeakDb > -1 dBFS or clipRatio >= 1%', () => {
    const monitor = new AudioHealthMonitor()
    // 0.95 peak is ~ -0.45 dBFS (> -1 dBFS)
    const hot = sineFrame(1024, 0.95)
    const metrics = monitor.analyzeFrame(hot)
    expect(metrics.truePeakDb).toBeGreaterThan(-1)
    expect(metrics.warning).toBe('clipping')

    // Hard clipped samples
    const clipped = new Float32Array(1024)
    for (let i = 0; i < 20; i++) clipped[i] = 1.0
    const clipMetrics = monitor.analyzeFrame(clipped)
    expect(clipMetrics.clipRatio).toBeGreaterThanOrEqual(0.01)
    expect(clipMetrics.warning).toBe('clipping')
  })

  it('detects noisy low-SNR room when noiseFloorDb > -45 dB and snrDb < 15 dB', () => {
    const monitor = new AudioHealthMonitor()
    // Constant loud ambient hum around -32 dBFS (amplitude ~0.035 -> rms ~0.025 = -32 dB)
    const noisyFrame = sineFrame(1024, 0.035, 180)
    let latest = monitor.analyzeFrame(noisyFrame)
    for (let i = 0; i < 10; i++) {
      latest = monitor.analyzeFrame(noisyFrame)
    }
    expect(latest.noiseFloorDb).toBeGreaterThan(-45)
    expect(latest.snrDb).toBeLessThan(15)
    expect(latest.warning).toBe('noisy')
  })

  it('reports healthy (warning = null) for clean speech over a quiet noise floor', () => {
    const monitor = new AudioHealthMonitor()
    // Quiet room (-66 dBFS)
    const quiet = sineFrame(1024, 0.0007, 120)
    for (let i = 0; i < 6; i++) monitor.analyzeFrame(quiet)

    // Clear speech (-18 dBFS peak ~0.18, rms ~0.13)
    const speech = sineFrame(1024, 0.18, 300)
    let latest = monitor.analyzeFrame(speech)
    for (let i = 0; i < 6; i++) latest = monitor.analyzeFrame(speech)

    expect(latest.truePeakDb).toBeLessThan(-1)
    expect(latest.snrDb).toBeGreaterThanOrEqual(15)
    expect(latest.warning).toBeNull()
  })

  it('detects silent / dead mic after > 2.5s below -58 dBFS and resets on voice', () => {
    const monitor = new AudioHealthMonitor({ sampleRate: 16_000 })
    // 1024 samples at 16kHz = 64 ms per frame -> 40 frames = 2560 ms > 2500 ms
    const silent = new Float32Array(1024)
    let metrics = monitor.analyzeFrame(silent)
    for (let i = 1; i < 38; i++) {
      metrics = monitor.analyzeFrame(silent)
    }
    expect(metrics.warning).toBeNull() // ~2432 ms < 2500 ms

    metrics = monitor.analyzeFrame(silent)
    metrics = monitor.analyzeFrame(silent)
    expect(metrics.silentMs).toBeGreaterThan(2500)
    expect(metrics.warning).toBe('silent')

    // Speaking resets silence immediately
    const active = monitor.analyzeFrame(sineFrame(1024, 0.15))
    expect(active.silentMs).toBe(0)
    expect(active.warning).toBeNull()
  })

  it('analyzes 1024-sample frames fast (average well under 0.05ms per frame)', () => {
    const monitor = new AudioHealthMonitor()
    const frame = sineFrame(1024, 0.2)
    // Warm up JIT
    for (let i = 0; i < 100; i++) monitor.analyzeFrame(frame)
    const iterations = 1000
    const start = performance.now()
    for (let i = 0; i < iterations; i++) {
      monitor.analyzeFrame(frame)
    }
    const avgMs = (performance.now() - start) / iterations
    expect(avgMs).toBeLessThan(0.05)
  })
})

describe('shouldSwitchAwayFromBuiltInMic (R9 clamshell fallback)', () => {
  it('recommends an external hardware mic when lid is closed on MacBook built-in mic', () => {
    const decision = shouldSwitchAwayFromBuiltInMic(true, 'MacBook Pro Microphone', [
      'MacBook Pro Microphone',
      'BlackHole 2ch',
      'AirPods Pro',
      'Jabra Evolve2 65'
    ])
    expect(decision).toEqual({ shouldSwitch: true, recommendedMic: 'AirPods Pro' })
  })

  it('does not switch when lid is open or already using an external mic', () => {
    expect(shouldSwitchAwayFromBuiltInMic(false, 'MacBook Pro Microphone', ['AirPods Pro'])).toEqual({
      shouldSwitch: false,
      recommendedMic: null
    })
    expect(shouldSwitchAwayFromBuiltInMic(true, 'Shure MV7 USB', ['MacBook Pro Microphone', 'AirPods Pro'])).toEqual({
      shouldSwitch: false,
      recommendedMic: null
    })
  })

  it('does not switch to virtual loopback devices when no physical fallback exists', () => {
    expect(
      shouldSwitchAwayFromBuiltInMic(true, 'Built-in Microphone', [
        'Built-in Microphone',
        'BlackHole 2ch',
        'ZoomAudioDevice'
      ])
    ).toEqual({
      shouldSwitch: false,
      recommendedMic: null
    })
  })
})
