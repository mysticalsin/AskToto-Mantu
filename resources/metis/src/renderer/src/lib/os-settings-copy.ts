/**
 * The words every permission row uses when the operating system has refused something (C32, Apple HIG Privacy
 * and Settings): one action titled for the platform, opening the exact pane, and one sentence that says where to
 * click once it is open. Platform is a parameter so every row can be rendered for macOS and Windows on any host.
 *
 * Pane names: macOS 15 calls Screen Recording "Screen & System Audio Recording" and Login Items "Login Items &
 * Extensions" (macOS 13/14: "Screen Recording", "Login Items"); the copy names the shared start of each.
 */
import { settingsCopyPlatform, type CopyPlatform } from '@shared/encryption-at-rest-copy'

export type OsSettingsTarget = 'microphone' | 'screenRecording' | 'notifications' | 'loginItems'

/** The one button that opens the OS pane. macOS says System Settings. Other computers say Settings. */
export function openSettingsTitle(windows?: boolean): 'Open System Settings' | 'Open Settings' {
  const host = windows === undefined ? settingsCopyPlatform() : windows ? 'windows' : 'mac'
  return host === 'mac' ? 'Open System Settings' : 'Open Settings'
}

/** The one action when a change only applies to the next process (macOS Screen Recording). */
export const RELAUNCH_TITLE = 'Relaunch'

const WHERE: Record<OsSettingsTarget, { mac: string; windows: string }> = {
  microphone: {
    mac: 'Turn on Métis in System Settings › Privacy & Security › Microphone.',
    windows:
      'Turn on Microphone access and Let desktop apps access your microphone in Settings › Privacy & security › Microphone.'
  },
  screenRecording: {
    mac: 'Turn on Métis in System Settings › Privacy & Security › Screen & System Audio Recording, then relaunch Métis.',
    windows: 'Turn on screen capture for desktop apps in Settings › Privacy & security, on the page that opens.'
  },
  notifications: {
    mac: 'Turn on Allow Notifications for Métis in System Settings › Notifications.',
    windows: 'Turn on notifications for Métis in Settings › System › Notifications.'
  },
  loginItems: {
    mac: 'Turn on Métis in System Settings › General › Login Items.',
    windows: 'Turn on Métis in Settings › Apps › Startup.'
  }
}

/** The level meter's denied state. Linux has no microphone pane, so it shows the sentence and no button. */
export function micMeterDeniedNote(platform: CopyPlatform): {
  button: 'Open System Settings' | 'Open Settings' | null
  text: string
} {
  if (platform === 'linux') {
    return {
      button: null,
      text: `Microphone access is off for Métis. ${osSettingsWhere('microphone', 'linux')}`
    }
  }
  const windows = platform === 'windows'
  const lead = windows
    ? 'Windows is blocking the microphone.'
    : "Microphone access is off for Métis, and macOS won't ask again."
  return { button: openSettingsTitle(windows), text: `${lead} ${osSettingsWhere('microphone', windows)}` }
}

/** Where to click in the pane the action opens. An omitted platform follows this computer. */
export function osSettingsWhere(target: OsSettingsTarget, windows?: boolean | 'linux'): string {
  const host =
    windows === 'linux' ? 'linux' : windows === undefined ? settingsCopyPlatform() : windows ? 'windows' : 'mac'
  if (host === 'windows') return WHERE[target].windows
  if (host === 'linux') return 'There is no settings page for this on this computer.'
  return WHERE[target].mac
}
