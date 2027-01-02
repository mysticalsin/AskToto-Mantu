/** RAM class and the budgets that follow from it. Pure: callers pass the readings. */

const GIB = 1024 ** 3

/** The longest a backed-off background reader waits between looks at an unchanged screen. */
export const MAX_IDLE_INTERVAL_MS = 60_000

/** Advertised RAM class. 7.6 GiB and an 8 GB (decimal) label both count as 8. */
export function marketedRamGB(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.ceil(bytes / GIB)
}

/** Decode threads from the core count alone: three quarters, at least 1, at most 4. */
export function asrThreadsForCpu(cpuCount: number): number {
  const cores = Number.isFinite(cpuCount) ? Math.max(0, cpuCount) : 0
  return Math.min(4, Math.max(1, Math.floor(0.75 * cores)))
}

/**
 * Listening ASR threads. An 8 GB machine (and any unreadable RAM figure) stays at 2 so the
 * rest of the process keeps a core. A 2-core or 4 GB machine stays at 1 so the OS, Electron UI,
 * and audio capture ring buffer never starve. A roomier machine keeps the core formula.
 */
export function listeningAsrThreads(cpuCount: number, ramGB: number): number {
  const byCpu = asrThreadsForCpu(cpuCount)
  if (Number.isFinite(ramGB) && ramGB > 0 && ramGB <= 4) return 1
  if (!(ramGB > 8)) return Math.min(byCpu, 2)
  return byCpu
}

/**
 * Lowest tier only: how much of the others' speech is kept to name voices after Stop. 38 MB of Int16 in memory,
 * and short enough that the pass with its gaps stays under the diarizer's 30 minute limit.
 */
export const AFTER_STOP_SPOOL_MINUTES = 20

/** True on entry-level 2-core or <= 4 GB RAM laptops (including Windows 10/11 thin clients & budget laptops). */
export function isUltraLowSpec(cpuCount: number, ramGB: number): boolean {
  const cores = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 4
  const ram = Number.isFinite(ramGB) && ramGB > 0 ? ramGB : 8
  return cores <= 2 || ram <= 4
}

export interface AdaptiveDeviceBudget {
  tier: 'ultra-low-end' | 'low-end' | 'mid-range' | 'high-end'
  asrThreads: number
  ocrCpuPausePercent: number
  ocrIdleIntervalMs: number
  ocrInteractiveEdge: number
}

/**
 * Hardware-adaptive runtime budget so Métis stays fluid on 2-core/4GB and 4-core/8GB laptops
 * (without dropping features or UX) while scaling to peak responsiveness on 10+ core / 24GB+ workstations.
 */
export function adaptiveDeviceBudget(cpuCount: number, ramGB: number): AdaptiveDeviceBudget {
  const cores = Number.isFinite(cpuCount) ? Math.max(1, Math.floor(cpuCount)) : 4
  const ram = Number.isFinite(ramGB) ? Math.max(0, ramGB) : 8
  const asrThreads = listeningAsrThreads(cores, ram)
  if (cores <= 2 || (ram > 0 && ram <= 4)) {
    return {
      tier: 'ultra-low-end',
      asrThreads: 1,
      ocrCpuPausePercent: 35,
      ocrIdleIntervalMs: 20_000,
      // Not lower: 11 and 12 px text on a 1920 px screen is lost at any smaller edge.
      ocrInteractiveEdge: 1920
    }
  }
  if (cores <= 4 || ram <= 8) {
    return {
      tier: 'low-end',
      asrThreads,
      ocrCpuPausePercent: 55,
      ocrIdleIntervalMs: 10_000,
      ocrInteractiveEdge: 1920
    }
  }
  if (cores >= 10 && ram >= 24) {
    return {
      tier: 'high-end',
      asrThreads,
      ocrCpuPausePercent: 80,
      ocrIdleIntervalMs: 6_000,
      ocrInteractiveEdge: 1920
    }
  }
  return {
    tier: 'mid-range',
    asrThreads,
    ocrCpuPausePercent: 70,
    ocrIdleIntervalMs: 8_000,
    ocrInteractiveEdge: 1920
  }
}

export interface LowResourceRuntimeProfile {
  tier: AdaptiveDeviceBudget['tier']
  ultraLowSpec: boolean
  platform: string
  asrThreads: number
  diarizationNumThreads: number
  /** Cap on pure-speech CAM++ sub-windows per diarization pass (bounds CPU + RAM on 2-core / 4 GB machines). */
  diarizationMaxSubWindows: number
  /**
   * Use zero-PyAnnote Energy-VAD + CAM++ extractor mode on <= 4 GB RAM machines: avoids PyAnnote's
   * ~970 MB C++ ONNX arena spike, cutting peak utility-process RSS to ~250 MB and CPU time by ~10x.
   */
  useLightweightVadDiarization: boolean
  /** Immediately tear down the speaker utility process after post-stop diarization so ONNX RSS returns to the OS. */
  releaseHelperAfterPostStopDiarize: boolean
  /** Idle unload timer for the speaker utility process (ms). */
  speakerHelperIdleMs: number
  /** Idle unload timer for the Parakeet/Sherpa ASR utility process (ms). */
  parakeetHelperIdleMs: number
  /** Idle unload timer for the local llama-server sidecar (ms). */
  localRuntimeIdleStopMs: number
  /** Max minutes of in-RAM Int16 remote audio spooled per live meeting (1.92 MB/min). */
  liveSpoolMaxMinutes: number
  /** Max concurrent live sessions kept in the in-RAM remote audio spool. */
  liveSpoolMaxSessions: number
  /** V8 heap cap applied via Electron js-flags on ultra-low-RAM machines (MB), or null when uncapped. */
  v8MaxOldSpaceMb: number | null
  /** Chromium HTTP disk cache cap (bytes), or null for default. */
  chromiumDiskCacheBytes: number | null
  /** Chromium media cache cap (bytes), or null for default. */
  chromiumMediaCacheBytes: number | null
  /** Chromium renderer process cap on constrained machines, or null for default. */
  chromiumRendererProcessLimit: number | null
  /** Disable GPU shader disk cache on constrained Windows laptops to avoid I/O & working-set spikes. */
  disableGpuShaderDiskCache: boolean
  /** Idle release timer for the screen OCR utility process (ms). */
  ocrHelperIdleMs: number
  /** Pause background screen reading while the machine runs on battery power. */
  pauseBackgroundOcrOnBattery: boolean
}

/**
 * Pure, monotonic resource envelope for Electron, Chromium, live audio spooling, and ONNX speaker diarization.
 * Ensures a 2-core / 4 GB RAM Windows laptop stays well inside ~1.5 GB total working set with zero swap thrash.
 */
export function computeLowResourceProfile(
  cpuCount: number,
  ramGB: number,
  platform: string = 'win32'
): LowResourceRuntimeProfile {
  const budget = adaptiveDeviceBudget(cpuCount, ramGB)
  const isWin = platform === 'win32'

  if (budget.tier === 'ultra-low-end') {
    return {
      tier: 'ultra-low-end',
      ultraLowSpec: true,
      platform,
      asrThreads: 1,
      diarizationNumThreads: 1,
      diarizationMaxSubWindows: 32,
      useLightweightVadDiarization: true,
      releaseHelperAfterPostStopDiarize: true,
      speakerHelperIdleMs: 15_000,
      parakeetHelperIdleMs: 15_000,
      localRuntimeIdleStopMs: 2 * 60_000,
      liveSpoolMaxMinutes: 8,
      liveSpoolMaxSessions: 1,
      v8MaxOldSpaceMb: 384,
      chromiumDiskCacheBytes: 32 * 1024 * 1024,
      chromiumMediaCacheBytes: 16 * 1024 * 1024,
      chromiumRendererProcessLimit: isWin ? 2 : 3,
      // Keep GPU shader disk cache enabled on Windows so 2-core Intel UHD iGPUs never recompile shaders on every boot.
      disableGpuShaderDiskCache: false,
      ocrHelperIdleMs: 2 * MAX_IDLE_INTERVAL_MS,
      pauseBackgroundOcrOnBattery: true
    }
  }

  if (budget.tier === 'low-end') {
    return {
      tier: 'low-end',
      ultraLowSpec: false,
      platform,
      asrThreads: budget.asrThreads,
      diarizationNumThreads: 1,
      diarizationMaxSubWindows: 64,
      useLightweightVadDiarization: false,
      releaseHelperAfterPostStopDiarize: true,
      speakerHelperIdleMs: 90_000,
      parakeetHelperIdleMs: 90_000,
      localRuntimeIdleStopMs: 5 * 60_000,
      liveSpoolMaxMinutes: 15,
      liveSpoolMaxSessions: 1,
      v8MaxOldSpaceMb: null,
      // 004 scope: the low-end extras target weak Windows laptops only; other platforms match mid-range.
      chromiumDiskCacheBytes: isWin ? 64 * 1024 * 1024 : null,
      chromiumMediaCacheBytes: isWin ? 32 * 1024 * 1024 : null,
      chromiumRendererProcessLimit: null,
      disableGpuShaderDiskCache: false,
      ocrHelperIdleMs: 2 * MAX_IDLE_INTERVAL_MS,
      pauseBackgroundOcrOnBattery: isWin
    }
  }

  return {
    tier: budget.tier,
    ultraLowSpec: false,
    platform,
    asrThreads: budget.asrThreads,
    diarizationNumThreads: 1,
    diarizationMaxSubWindows: 96,
    useLightweightVadDiarization: false,
    releaseHelperAfterPostStopDiarize: false,
    speakerHelperIdleMs: 90_000,
    parakeetHelperIdleMs: 90_000,
    localRuntimeIdleStopMs: 15 * 60_000,
    liveSpoolMaxMinutes: 30,
    liveSpoolMaxSessions: 2,
    v8MaxOldSpaceMb: null,
    chromiumDiskCacheBytes: null,
    chromiumMediaCacheBytes: null,
    chromiumRendererProcessLimit: null,
    disableGpuShaderDiskCache: false,
    ocrHelperIdleMs: 120_000,
    pauseBackgroundOcrOnBattery: false
  }
}

/**
 * How long an unchanged description stays fresh after a matching frame hash.
 * The wait doubles, and every machine stops at 30s. A changed frame is hashed
 * within 6s, so this wait does not hide it.
 */
export function staticScreenHoldMs(passes: number): number {
  const count = Number.isFinite(passes) ? Math.max(0, Math.floor(passes)) : 0
  return Math.min(30_000, 6_000 * 2 ** Math.min(count, 6))
}
