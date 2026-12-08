// Platform-correct keyboard-shortcut display. macOS shows modifier glyphs (⌘⌥⇧⌃↵); Windows and Linux
// show the word tokens users there expect (Ctrl, Alt, Shift, Win/Super, Enter). The app stores every shortcut
// as an Electron accelerator string ("CommandOrControl+Shift+S"), so both the Settings key chips and the
// static hints/tooltips scattered across the UI render through the SAME two helpers here, and no component
// hardcodes a glyph from the wrong OS.

// Electron sets navigator.platform to "Win32" on Windows, "MacIntel" on macOS, "Linux x86_64" on Linux.
const rawPlatform = typeof navigator !== 'undefined' ? navigator.platform || '' : ''
export const isWindows = rawPlatform.toLowerCase().includes('win')
export const isLinux = rawPlatform.toLowerCase().includes('linux')
export const isMac = !isWindows && !isLinux
export const deviceOsLabel: 'macOS' | 'Windows' | 'Linux' = isWindows ? 'Windows' : isLinux ? 'Linux' : 'macOS'

/**
 * Render an Electron accelerator string for the current OS, keeping the "+" separators so callers that
 * split into per-key chips (Settings) still work. macOS -> glyphs; Windows/Linux -> word tokens.
 */
export function displayAccelerator(a: string): string {
  if (!a) return ''
  if (!isMac) {
    const metaWord = isWindows ? 'Win' : 'Super'
    return a
      .replace(/CommandOrControl/g, 'Ctrl')
      .replace(/CmdOrCtrl/g, 'Ctrl')
      .replace(/Command/g, metaWord)
      .replace(/\bCmd\b/g, metaWord)
      .replace(/Meta/g, metaWord)
      .replace(/Super/g, metaWord)
      .replace(/Control/g, 'Ctrl')
      .replace(/Option/g, 'Alt')
      .replace(/Return/g, 'Enter')
  }
  return a
    .replace(/CommandOrControl/g, '⌘')
    .replace(/CmdOrCtrl/g, '⌘')
    .replace(/Command/g, '⌘')
    .replace(/\bCmd\b/g, '⌘')
    .replace(/Meta/g, '⌘')
    .replace(/Super/g, '⌘')
    .replace(/Control/g, '⌃')
    .replace(/\bCtrl\b/g, '⌃')
    .replace(/Shift/g, '⇧')
    .replace(/Alt/g, '⌥')
    .replace(/Option/g, '⌥')
    .replace(/Return/g, '↵')
}

/**
 * Compact one-token label for inline hints and tooltips (e.g. "⌘⇧S" on mac, "Ctrl+Shift+S" on Windows/Linux).
 * Mac glyphs read fine run together; word tokens need the "+" to stay legible, so only mac drops it.
 */
export function accelLabel(a: string): string {
  const d = displayAccelerator(a)
  return isMac ? d.replace(/\+/g, '') : d
}
