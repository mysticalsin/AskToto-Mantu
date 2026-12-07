/** Cold-start clock. A quiet packaged-like launch fails when the first window or ready is over 2 s. */

export const LAUNCH_BUDGET_MS = 2000
export const QUIET_LOAD5_MAX = 20

export interface LaunchSample {
  load5: number | null
  windowMs: number | null
  readyMs: number | null
}

export interface LaunchVerdict {
  verdict: 'pass' | 'fail' | 'skip'
  reason: string
}

export interface LaunchSeriesVerdict extends LaunchVerdict {
  kept: number
  discarded: number
}

export function judgeLaunchSample(sample: LaunchSample): LaunchVerdict {
  if (sample.load5 == null || !Number.isFinite(sample.load5)) {
    return { verdict: 'fail', reason: 'load unread' }
  }
  if (sample.load5 > QUIET_LOAD5_MAX) {
    return { verdict: 'skip', reason: `load5 ${sample.load5} > 20` }
  }
  if (sample.windowMs == null || !Number.isFinite(sample.windowMs) || sample.windowMs < 0) {
    return { verdict: 'fail', reason: 'first window unread' }
  }
  if (sample.readyMs == null || !Number.isFinite(sample.readyMs) || sample.readyMs < 0) {
    return { verdict: 'fail', reason: 'ready unread' }
  }
  if (sample.windowMs > LAUNCH_BUDGET_MS) {
    return { verdict: 'fail', reason: 'first window over 2 s' }
  }
  if (sample.readyMs > LAUNCH_BUDGET_MS) {
    return { verdict: 'fail', reason: 'ready over 2 s' }
  }
  return { verdict: 'pass', reason: 'first window and ready within 2 s' }
}

export function judgeLaunchSeries(runs: LaunchSample[]): LaunchSeriesVerdict {
  if (runs.length === 0) {
    return { verdict: 'skip', reason: 'no sample', kept: 0, discarded: 0 }
  }
  let kept = 0
  let discarded = 0
  let failure: LaunchVerdict | null = null
  for (const run of runs) {
    if (run.load5 != null && Number.isFinite(run.load5) && run.load5 > QUIET_LOAD5_MAX) {
      discarded += 1
      continue
    }
    const verdict = judgeLaunchSample(run)
    if (verdict.verdict === 'fail') failure = verdict
    kept += 1
  }
  if (failure) return { ...failure, kept, discarded }
  if (kept === 0) return { verdict: 'skip', reason: 'load5 > 20', kept, discarded }
  return { verdict: 'pass', reason: 'kept runs within 2 s', kept, discarded }
}

export function parseLoadavg(text: string): { load1: number; load5: number; load15: number } | null {
  const nums = text.match(/[\d.]+/g)
  if (!nums || nums.length < 3) return null
  const [load1, load5, load15] = nums.slice(0, 3).map(Number)
  if (![load1, load5, load15].every((value) => Number.isFinite(value))) return null
  return { load1, load5, load15 }
}

function stampMs(ts: unknown): number | null {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts
  if (typeof ts === 'string' && ts.trim()) {
    const parsed = Date.parse(ts)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Milliseconds from process start to the first app.renderer.ready audit row. */
export function readyOffsetMs(auditText: string, processStartMs: number): number | null {
  if (!Number.isFinite(processStartMs)) return null
  for (const line of auditText.split('\n')) {
    if (!line.includes('"app.renderer.ready"')) continue
    const start = line.indexOf('{')
    if (start < 0) continue
    try {
      const record = JSON.parse(line.slice(start)) as { event?: unknown; ts?: unknown }
      if (record.event !== 'app.renderer.ready') continue
      const stamp = stampMs(record.ts)
      if (stamp == null) continue
      const offset = stamp - processStartMs
      if (!Number.isFinite(offset) || offset < 0) return null
      return offset
    } catch {
      continue
    }
  }
  return null
}

/** First on-screen window from a poll line `x y w h epochMs`. Bounds only. */
export function windowOffsetMs(pollLine: string, processStartMs: number): number | null {
  if (!Number.isFinite(processStartMs)) return null
  const parts = pollLine.trim().split(/\s+/)
  if (parts.length < 5) return null
  const stamp = Number(parts[4])
  if (!Number.isFinite(stamp)) return null
  const offset = Math.round(stamp - processStartMs)
  if (!Number.isFinite(offset) || offset < 0) return null
  return offset
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Read a launch sample from a launch-fast run (loadStart.load5) or a flat sample.
 * A finite loadStart.load5 wins. Otherwise a finite top-level load5 is used.
 */
export function sampleFromLaunchFastRun(value: unknown): LaunchSample {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { load5: null, windowMs: null, readyMs: null }
  }
  const run = value as { load5?: unknown; windowMs?: unknown; readyMs?: unknown; loadStart?: unknown }
  const start = run.loadStart
  const nested = start && typeof start === 'object' ? finiteNumber((start as { load5?: unknown }).load5) : null
  return {
    load5: nested ?? finiteNumber(run.load5),
    windowMs: finiteNumber(run.windowMs),
    readyMs: finiteNumber(run.readyMs)
  }
}

/** Build one sample from a load line, a window-poll line, and the audit log. */
export function sampleFromArtifacts(input: {
  loadText: string
  pollLine: string
  auditText: string
  processStartMs: number
}): LaunchSample {
  const load = parseLoadavg(input.loadText)
  return {
    load5: load ? load.load5 : null,
    windowMs: windowOffsetMs(input.pollLine, input.processStartMs),
    readyMs: readyOffsetMs(input.auditText, input.processStartMs)
  }
}

/** The owner demo and the real-identity app are never measured. */
export function refuseMeasuredApp(appPath: string): string | null {
  const norm = appPath.replace(/\\/g, '/').trim()
  if (!norm) return 'missing app'
  if (norm.includes('--remote-debugging-port=9334')) return 'demo port 9334'
  if (/\/Applications\/Metis QA\.app\/?$/.test(norm)) return 'owner demo app'
  if (norm.includes('com.mantu.asktoto') && !norm.includes('com.mantu.asktoto.qa')) return 'real identity app'
  return null
}

export function launchClockPlatform(platform: string): LaunchVerdict | null {
  if (platform === 'darwin') return null
  if (platform === 'win32') {
    return { verdict: 'skip', reason: 'window poll is macOS; Windows launch clock is not measured here' }
  }
  return { verdict: 'skip', reason: 'window poll is macOS; this platform is not measured here' }
}

export function isPackagedLikeBuild(appPath: string, exists: (path: string) => boolean): boolean {
  if (refuseMeasuredApp(appPath)) return false
  const norm = appPath.replace(/\\/g, '/').replace(/\/$/, '')
  if (norm.endsWith('/out/main/index.js')) return exists(norm)
  if (norm.endsWith('/out/main')) return exists(`${norm}/index.js`)
  if (norm.endsWith('.app')) return exists(`${norm}/Contents/Info.plist`)
  return exists(`${norm}/out/main/index.js`)
}

export function measurePackagedLike(input: {
  appPath: string
  load5: number | null
  platform: string
  exists: (path: string) => boolean
  readClock: () => { windowMs: number | null; readyMs: number | null }
}): LaunchVerdict {
  const refused = refuseMeasuredApp(input.appPath)
  if (refused) return { verdict: 'fail', reason: refused }
  const platform = launchClockPlatform(input.platform)
  if (platform) return platform
  if (input.load5 == null || !Number.isFinite(input.load5)) {
    return { verdict: 'fail', reason: 'load unread' }
  }
  if (input.load5 > QUIET_LOAD5_MAX) {
    return { verdict: 'skip', reason: `load5 ${input.load5} > 20` }
  }
  if (!isPackagedLikeBuild(input.appPath, input.exists)) {
    return { verdict: 'fail', reason: 'not a packaged-like build' }
  }
  const clock = input.readClock()
  return judgeLaunchSample({ load5: input.load5, windowMs: clock.windowMs, readyMs: clock.readyMs })
}

export function cliFromSample(sample: LaunchSample): { code: number; line: string } {
  const verdict = judgeLaunchSample(sample)
  const code = verdict.verdict === 'fail' ? 1 : 0
  return { code, line: `${verdict.verdict}: ${verdict.reason}` }
}
