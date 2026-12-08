// Electron accelerator safety — the last gate before a stored hotkey string becomes an OS-global binding.
//
// settings.json is a user-editable file and the `shortcuts` field in ipc.ts accepts any string
// (deliberately: '' is the unbind sentinel), so main cannot treat what it reads as well-formed. MQA-184:
// the Settings recorder used to commit 'Shift+Tab', and globalShortcut.register happily claimed reverse-tab
// navigation process-wide for as long as Métis ran — a keyboard user then could not tab backwards anywhere.

/** Modifier tokens Electron accepts, lower-cased for comparison. */
const MODIFIERS = new Set([
  'command',
  'cmd',
  'control',
  'ctrl',
  'commandorcontrol',
  'cmdorctrl',
  'alt',
  'option',
  'altgr',
  'shift',
  'super',
  'meta'
])

/** Keys the OS and every app need for keyboard navigation — binding one globally takes it away everywhere. */
const RESERVED_KEYS = new Set(['tab'])

/**
 * Whether `accel` is a shape Métis is willing to bind globally: at least one real modifier (a bare key
 * would fire on ordinary typing), a main key that is not itself a modifier, and no reserved navigation key.
 */
export function isSafeAccelerator(accel: string): boolean {
  const parts = accel.split('+')
  const main = (parts.pop() ?? '').trim().toLowerCase()
  if (!main || MODIFIERS.has(main) || RESERVED_KEYS.has(main)) return false
  if (parts.length === 0) return false
  return parts.every((p) => MODIFIERS.has(p.trim().toLowerCase()))
}

/**
 * Adapt an Electron accelerator to the device OS so shortcuts synced or copied across Mac, Windows,
 * and Linux never bind nonexistent keys (like macOS Command/Option on Windows/Linux or Windows Super on Mac).
 */
export function adaptAcceleratorForPlatform(
  accel: string,
  platform: NodeJS.Platform = typeof process !== 'undefined' && process.platform ? process.platform : 'darwin'
): string {
  const trimmed = accel.trim()
  if (!trimmed) return ''
  const tokens = trimmed.split('+').map((t) => t.trim()).filter(Boolean)
  if (tokens.length < 2) return trimmed
  const main = tokens[tokens.length - 1]
  const rawMods = tokens.slice(0, -1)
  const isMac = platform === 'darwin'
  const out: string[] = []
  const seen = new Set<string>()
  const add = (tok: string): void => {
    const key = tok.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(tok)
    }
  }
  const hasControl = rawMods.some((m) => /^(?:control|ctrl)$/i.test(m))
  const hasCommand = rawMods.some((m) => /^(?:command|cmd)$/i.test(m))
  for (const mod of rawMods) {
    const lower = mod.toLowerCase()
    if (isMac) {
      if (lower === 'super') add('CommandOrControl')
      else if (lower === 'option') add('Alt')
      else add(mod)
    } else {
      if (lower === 'command' || lower === 'cmd') {
        // macOS Control+Command+<key> would collapse to Control+Control; promote the second modifier to Alt.
        add(hasControl && hasCommand ? 'Alt' : 'CommandOrControl')
      } else if (lower === 'option') {
        add('Alt')
      } else {
        add(mod)
      }
    }
  }
  out.push(main)
  return out.join('+')
}
