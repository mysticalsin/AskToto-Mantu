/**
 * Read-only macOS probes for the meeting-window reader.
 * `ask` is never true: a missing grant stays unknown and the reader does not spawn.
 */
import { createDesktopPermissionProbes } from '../../desktop-permission-probes'
import { isPackagedBuild } from '../../dev-env'
import type { OsPermissionProbes } from '../grants'

export interface MeetingUiRuntime {
  packaged: boolean
  osProbe: OsPermissionProbes
}

let cached: MeetingUiRuntime | null = null

/** Tests pin the runtime. Production calls are ignored. */
export function bindMeetingUiRuntimeForTests(next: MeetingUiRuntime | null): void {
  if (!process.env.VITEST) return
  cached = next
}

export function currentMeetingUiRuntime(): MeetingUiRuntime {
  if (cached) return cached
  const probes = createDesktopPermissionProbes()
  cached = {
    packaged: isPackagedBuild(),
    osProbe: {
      platform: process.platform,
      accessibilityTrusted: () => {
        try {
          return probes.accessibilityTrusted()
        } catch {
          return false
        }
      },
      automationStatus: async (bundleId) => {
        try {
          return (await probes.automationStatus(bundleId, { ask: false })) ?? 'unknown'
        } catch {
          return 'unknown'
        }
      }
    }
  }
  return cached
}
