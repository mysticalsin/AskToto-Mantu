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
  if (!hw.ultraLowSpec) return
  if (hw.v8MaxOldSpaceMb) {
    commandLine.appendSwitch('js-flags', `--max-old-space-size=${hw.v8MaxOldSpaceMb}`)
  }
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
