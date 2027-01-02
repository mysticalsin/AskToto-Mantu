/**
 * The dictation window has its own device ids, so it finds the chosen microphone by name. Names are only readable
 * once the microphone has been allowed, so this runs at start-up and after a microphone opens, and fills the name
 * for a choice made before names were saved.
 */
export async function rememberMicLabel(): Promise<void> {
  try {
    const settings = await window.toto.getSettings()
    if (!settings?.micDeviceId) return
    const devices = await navigator.mediaDevices.enumerateDevices()
    const chosen = devices.find((d) => d.kind === 'audioinput' && d.deviceId === settings.micDeviceId)
    const label = chosen?.label.slice(0, 200)
    if (label && label !== settings.micDeviceLabel) await window.toto.setSettings({ micDeviceLabel: label })
  } catch {
    /* not readable yet: the next microphone open tries again */
  }
}
