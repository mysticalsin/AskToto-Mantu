import { cpus, totalmem } from 'node:os'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'

export interface CommandLineLike {
  appendSwitch(name: string, value?: string): void
}

/**
 * Entry-level 2-core / <= 4 GB RAM laptops (especially Windows 10/11): bound Chromium & V8 working sets
 * before app ready so Métis stays responsive inside ~1.5 GB available RAM without Windows swap thrash.
 */
export function applyLowSpecChromiumSwitches(
  commandLine: CommandLineLike,
  cpuCount = cpus().length,
  totalRamBytes = totalmem(),
  platform = process.platform
): void {
  const hw = computeLowResourceProfile(cpuCount, marketedRamGB(totalRamBytes), platform)
  const engineFlags: string[] = []
  if (hw.v8MaxOldSpaceMb) engineFlags.push(`--max-old-space-size=${hw.v8MaxOldSpaceMb}`)
  // The window hears each side of a meeting on a time-critical thread. V8 tidies such a thread's memory together with
  // helper threads of normal priority. With fewer than four processors the helpers can be left without one, and then the
  // sound, the window and everything else stand still for seconds. Without helpers there is nothing to wait for.
  if (cpuCount < 4) engineFlags.push('--single-threaded-gc')
  if (engineFlags.length > 0) commandLine.appendSwitch('js-flags', engineFlags.join(' '))
  if (hw.chromiumDiskCacheBytes) {
    commandLine.appendSwitch('disk-cache-size', String(hw.chromiumDiskCacheBytes))
  }
  if (hw.chromiumMediaCacheBytes) {
    commandLine.appendSwitch('media-cache-size', String(hw.chromiumMediaCacheBytes))
  }
  if (hw.chromiumRendererProcessLimit) {
    commandLine.appendSwitch('renderer-process-limit', String(hw.chromiumRendererProcessLimit))
  }
  if (hw.disableGpuShaderDiskCache) {
    commandLine.appendSwitch('disable-gpu-shader-disk-cache')
  }
}
