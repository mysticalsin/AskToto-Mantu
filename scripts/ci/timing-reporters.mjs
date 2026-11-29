// The speech event-loop budget changes src/ only. This file stays on the diff so Build & Test's
// path filter also schedules the required quality jobs for that pull request.
import { fileURLToPath } from 'node:url'

/**
 * Extra Vitest reporters for the timing artifact. Empty unless METIS_CI_TIMINGS is set,
 * so a local `npm test` keeps Vitest's default reporter and writes nothing.
 *
 * @param {string} lane
 * @returns {Array<[string, { lane: string }]>}
 */
export function timingReporters(lane) {
  const dir = process.env.METIS_CI_TIMINGS?.trim()
  if (!dir) return []
  const reporter = fileURLToPath(new URL('./vitest-timing-reporter.mjs', import.meta.url))
  return [[reporter, { lane }]]
}

/**
 * Spread into a vitest `test` block that does not already set `reporters`.
 * Setting `reporters` replaces the default, so the default reporter stays in the list.
 *
 * @param {string} lane
 */
export function timingReporterConfig(lane) {
  const extra = timingReporters(lane)
  if (extra.length === 0) return {}
  return { reporters: ['default', ...extra] }
}
