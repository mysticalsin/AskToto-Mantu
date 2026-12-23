import { desktopCapturer, systemPreferences } from 'electron'

/** Titles of the open windows, or null when they cannot be read. Never raises a permission prompt. */
export async function openWindowTitles(): Promise<readonly string[] | null> {
  try {
    if (!desktopCapturer || typeof desktopCapturer.getSources !== 'function') return null
    if (process.platform === 'darwin') {
      if (typeof systemPreferences?.getMediaAccessStatus !== 'function') return null
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') return null
    }
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
    return sources.map((source) => source.name)
  } catch {
    return null
  }
}
