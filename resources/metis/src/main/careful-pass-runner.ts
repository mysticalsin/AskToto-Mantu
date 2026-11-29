/**
 * Background "careful" re-decode of one channel's saved meeting audio. It is the batch counterpart of the live
 * path: long pause-aligned windows (no 6 s cap), run only while it is cheap to do so:
 *  - interruptible: an AbortSignal is checked between windows and the windows decoded so far are always returned,
 *    so a partial pass still improves the transcript;
 *  - battery-aware: it will not start, and stops mid-pass, on low battery, low-power mode or thermal pressure;
 *  - polite: it yields to the event loop between windows and one window is decoded at a time.
 * Decode itself is injected (the Parakeet host in the app), so this module stays pure and testable.
 */
import { vadWindowsFromPcm } from '@shared/vad'
import type { CarefulWindow } from '@shared/careful-pass'
import {
  dropRepeatedBoundary,
  dropTrailingEcho,
  isPhantomWindow,
  restoreEchoMark
} from '@shared/transcript-filter'

export interface PowerSnapshot {
  onBattery: boolean
  /** 0 to 100. Required to run on battery: an unknown level is treated as not enough. */
  batteryPercent?: number
  lowPowerMode?: boolean
  thermalPressure?: 'nominal' | 'fair' | 'serious' | 'critical'
}

export type CarefulStopReason = 'aborted' | 'battery-low' | 'battery-unknown' | 'low-power-mode' | 'thermal'

/** Below this charge, on battery, the pass waits for AC power. */
export const CAREFUL_MIN_BATTERY_PERCENT = 30

export function carefulPassAllowed(
  power: PowerSnapshot
): { ok: true } | { ok: false; reason: Exclude<CarefulStopReason, 'aborted'> } {
  if (power.thermalPressure === 'serious' || power.thermalPressure === 'critical') {
    return { ok: false, reason: 'thermal' }
  }
  if (power.lowPowerMode) return { ok: false, reason: 'low-power-mode' }
  if (power.onBattery) {
    if (power.batteryPercent === undefined) return { ok: false, reason: 'battery-unknown' }
    if (power.batteryPercent < CAREFUL_MIN_BATTERY_PERCENT) return { ok: false, reason: 'battery-low' }
  }
  return { ok: true }
}

/**
 * Longest window the careful pass decodes. Longer windows read monolingual speech better but a window that spans a
 * change of language can come back with only one of the two languages. Measured on 160 real read-speech clips and
 * 20 two-language clips (WER, mono / code-switch): live 6 s windows 9.6% / 9.5%, careful 10 s 7.7% / 6.2%,
 * 12 s 7.8% / 8.8%, 15 s 7.0% / 12.9%, 25 s 6.7% / 16.1%. 10 s beats live on both.
 */
export const CAREFUL_WINDOW_SEC = 10

function settleWindows(windows: CarefulWindow[]): CarefulWindow[] {
  const kept: CarefulWindow[] = []
  for (const window of windows) {
    const cleaned = dropTrailingEcho(window.text)
    if (isPhantomWindow(cleaned)) continue
    const previous = kept[kept.length - 1]
    if (!previous) {
      const text = cleaned.trim()
      if (text) kept.push({ ...window, text })
      continue
    }
    const text = dropRepeatedBoundary(previous.text, cleaned)
    if (!text) {
      const marked = restoreEchoMark(previous.text, cleaned)
      if (marked !== previous.text) kept[kept.length - 1] = { ...previous, text: marked }
      continue
    }
    kept.push({ ...window, text })
  }
  return kept
}

export interface CarefulPassOptions {
  pcm: Float32Array
  sampleRate: number
  /** Wall-clock time of the first sample, so window times line up with the stored lines. */
  startMs: number
  transcribe: (samples: Float32Array) => Promise<string>
  power: () => PowerSnapshot
  yieldToUi: () => Promise<void>
  signal?: AbortSignal
  now?: () => number
  maxWindowSec?: number
}

export interface CarefulPassResult {
  windows: CarefulWindow[]
  completed: boolean
  stoppedBecause?: CarefulStopReason
  failedWindows: number
  /** Wall time spent inside decode calls. */
  decodeMs: number
}

export async function runCarefulPass(options: CarefulPassOptions): Promise<CarefulPassResult> {
  const { pcm, sampleRate, startMs, transcribe, power, yieldToUi, signal } = options
  const now = options.now ?? Date.now
  const spans = vadWindowsFromPcm(pcm, sampleRate, { maxWindowSec: options.maxWindowSec ?? CAREFUL_WINDOW_SEC })
  const result: CarefulPassResult = { windows: [], completed: true, failedWindows: 0, decodeMs: 0 }
  for (let i = 0; i < spans.length; i++) {
    if (signal?.aborted) {
      return {
        ...result,
        windows: settleWindows(result.windows),
        completed: false,
        stoppedBecause: 'aborted'
      }
    }
    const verdict = carefulPassAllowed(power())
    if (!verdict.ok) {
      return {
        ...result,
        windows: settleWindows(result.windows),
        completed: false,
        stoppedBecause: verdict.reason
      }
    }
    const span = spans[i]
    const began = now()
    try {
      const text = (await transcribe(pcm.subarray(span.start, span.end))).trim()
      if (text) {
        result.windows.push({
          startMs: startMs + Math.round((span.start / sampleRate) * 1000),
          endMs: startMs + Math.round((span.end / sampleRate) * 1000),
          text
        })
      }
    } catch {
      result.failedWindows += 1
    }
    result.decodeMs += now() - began
    if (i < spans.length - 1) await yieldToUi()
  }
  return { ...result, windows: settleWindows(result.windows) }
}
