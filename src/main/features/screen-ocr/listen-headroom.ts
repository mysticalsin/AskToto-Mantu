/**
 * Listen headroom for the background reader. OCR pauses when recent transcript partials are late,
 * so the live transcript never waits on a screen read.
 */
import { getResponsivenessRecorder } from '../../infra/observability/responsiveness-recorder'

/** p95 budget for the first partial, from src/shared/responsiveness-budgets.json. */
export const LISTEN_PARTIAL_BUDGET_MS = 1_000
const WINDOW = 20

/** True when the p95 of the latest finite samples is over the budget. Empty means the reader may run. */
export function listenPartialIsSlow(samples: readonly number[], budgetMs = LISTEN_PARTIAL_BUDGET_MS): boolean {
  const finite = samples.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(-WINDOW)
  if (finite.length === 0) return false
  const sorted = [...finite].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))
  return (sorted[index] ?? 0) > budgetMs
}

/** The recorder's first-partial samples, or nothing when the recorder cannot be read. */
export function defaultListenSamples(): number[] {
  try {
    const samples = getResponsivenessRecorder().snapshot().latencies.first_partial_ms
    return Array.isArray(samples) ? samples : []
  } catch {
    return []
  }
}
