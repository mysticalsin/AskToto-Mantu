/**
 * os-state.ts — Settings toggles that depend on the operating system show what the OS will actually do (Apple HIG,
 * Settings and Privacy), re-checked whenever Métis becomes active again, with a one-line reason and an
 * "Open System Settings" button when the OS refuses.
 */
import { useCallback, useEffect, useState } from 'react'
import type { LoginItemOsState, NotificationOsState, SettingsOsState } from '@shared/contracts/settings-os-state'
import { settingsCopyPlatform, type CopyPlatform } from '@shared/encryption-at-rest-copy'
import { onAppActive } from '../../lib/permission-ask'
import { osSettingsWhere } from '../../lib/os-settings-copy'

/** Explicit true is Windows and explicit false is a Mac, so tests stay stable. Omitted follows this computer. */
/** True is Windows, false is a Mac, `'linux'` is Linux. Omitted follows this computer. */
function copyHost(windows?: boolean | 'linux'): CopyPlatform {
  if (windows === 'linux') return 'linux'
  if (windows === true) return 'windows'
  if (windows === false) return 'mac'
  return settingsCopyPlatform()
}

export const LINUX_LOGIN_UNSUPPORTED = 'This computer cannot open Métis at login.'

function whereFor(target: Parameters<typeof osSettingsWhere>[0], host: CopyPlatform): string {
  return osSettingsWhere(target, host === 'windows' ? true : host === 'mac' ? false : undefined)
}

/** The OS state, read when Settings mounts and again each time Métis becomes active (focus or visible again). */
export function useSettingsOsState(): { osState: SettingsOsState | null; refreshOsState: () => Promise<void> } {
  const [osState, setOsState] = useState<SettingsOsState | null>(null)
  const refreshOsState = useCallback(async (): Promise<void> => {
    try {
      setOsState(await window.toto.settingsOsState())
    } catch {
      // Keep the last known state; the toggle falls back to the app's own cached value.
    }
  }, [])
  useEffect(() => {
    void refreshOsState()
    return onAppActive(() => void refreshOsState())
  }, [refreshOsState])
  return { osState, refreshOsState }
}

export type OsToggleView = { on: boolean; hint: string | null }

/**
 * Launch at login. `wanted` is the saved preference, `cached` main's last OS read (PublicSettings), `os` a fresh
 * read when available. The switch shows the OS truth; a refusal of a wanted login item gets the reason.
 */
export function loginItemView(
  wanted: boolean,
  cached: boolean,
  os: LoginItemOsState | null | undefined,
  windows?: boolean | 'linux'
): OsToggleView {
  if (!os?.supported) {
    if (copyHost(windows) === 'linux') return { on: false, hint: LINUX_LOGIN_UNSUPPORTED }
    return { on: cached, hint: null }
  }
  const host = copyHost(windows)
  const where = whereFor('loginItems', host)
  if (os.requiresApproval) {
    const refused =
      host === 'windows'
        ? 'Windows has turned off Métis in your startup apps.'
        : host === 'linux'
          ? 'This computer needs approval before Métis can open at login.'
          : 'macOS needs your approval before Métis can open at login.'
    return { on: false, hint: `${refused} ${where}` }
  }
  if (wanted && !os.enabled) {
    const missed =
      host === 'windows'
        ? "Windows didn't add Métis to your startup apps."
        : host === 'linux'
          ? "This computer didn't add Métis to its startup apps."
          : "macOS didn't add Métis to your login items."
    return { on: false, hint: `${missed} ${where}` }
  }
  return { on: os.enabled, hint: null }
}

/** Meeting alerts: on only when wanted and the OS lets Métis post notifications at all. */
export function notificationsView(
  wanted: boolean,
  os: NotificationOsState | null | undefined,
  windows?: boolean
): OsToggleView {
  if (!os || os.supported) return { on: wanted, hint: null }
  return {
    on: false,
    hint: `This computer isn't letting Métis show notifications. ${whereFor('notifications', copyHost(windows))}`
  }
}
