/** Recorded Rust OCR p95 from the M154 gate. A later run fails above twice those numbers. */

import { execFileSync } from 'node:child_process'

export const OCR_CHANGED_REGION_P95_MS = 38.6
export const OCR_FULL_FRAME_P95_MS = 159.4
export const OCR_REGRESSION_FACTOR = 2

export interface OcrSpeedVerdict {
  verdict: 'pass' | 'fail' | 'skip'
  reason: string
}

export function nearestRankP95(samples: number[]): number | null {
  if (samples.length === 0 || samples.some((sample) => !Number.isFinite(sample) || sample < 0)) return null
  const sorted = [...samples].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))
  return sorted[index]
}

export function judgeOcrSpeed(input: {
  changedP95Ms: number
  fullP95Ms: number
  load5: number | null
}): OcrSpeedVerdict {
  if (input.load5 == null || !Number.isFinite(input.load5)) {
    return { verdict: 'fail', reason: 'load unread' }
  }
  if (input.load5 > 20) {
    return { verdict: 'skip', reason: `load5 ${input.load5} > 20` }
  }
  if (!Number.isFinite(input.changedP95Ms) || input.changedP95Ms < 0) {
    return { verdict: 'fail', reason: 'changed-region p95 unread' }
  }
  if (!Number.isFinite(input.fullP95Ms) || input.fullP95Ms < 0) {
    return { verdict: 'fail', reason: 'full-frame p95 unread' }
  }
  const changedLimit = OCR_CHANGED_REGION_P95_MS * OCR_REGRESSION_FACTOR
  const fullLimit = OCR_FULL_FRAME_P95_MS * OCR_REGRESSION_FACTOR
  if (input.changedP95Ms > changedLimit) {
    return { verdict: 'fail', reason: `changed-region p95 ${input.changedP95Ms} ms above ${changedLimit} ms` }
  }
  if (input.fullP95Ms > fullLimit) {
    return { verdict: 'fail', reason: `full-frame p95 ${input.fullP95Ms} ms above ${fullLimit} ms` }
  }
  return { verdict: 'pass', reason: 'within 2x of the recorded p95' }
}

/** macOS one-minute load. Null when the probe cannot be read. */
export function readLoad5(): number | null {
  try {
    const raw = execFileSync('sysctl', ['-n', 'vm.loadavg'], { encoding: 'utf8' })
    const nums = raw.match(/[\d.]+/g)
    if (!nums || nums.length < 2) return null
    const load5 = Number(nums[1])
    return Number.isFinite(load5) ? load5 : null
  } catch {
    return null
  }
}
