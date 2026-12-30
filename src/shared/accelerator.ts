// Electron accelerator safety: the last gate before a stored hotkey string becomes an OS-global binding.
//
// settings.json is a user-editable file and the `shortcuts` field in ipc.ts accepts any string
// (deliberately: '' is the unbind sentinel), so main cannot treat what it reads as well-formed. MQA-184:
// the Settings recorder used to commit 'Shift+Tab', and globalShortcut.register happily claimed reverse-tab
// navigation process-wide for as long as Metis ran, so a keyboard user could not tab backwards anywhere.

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

/** Keys the OS and every app need for keyboard navigation: binding one globally takes it away everywhere. */
const RESERVED_KEYS = new Set(['tab'])

function splitAccelerator(accel: string): { rawMods: string[]; main: string } | null {
  const trimmed = accel.trim()
  if (!trimmed) return null
  if (/\+\s*\+$/.test(trimmed)) {
    const prefix = trimmed.replace(/\+\s*\+$/, '')
    const rawMods = prefix.split('+').map((t) => t.trim())
    return { rawMods, main: '+' }
  }
  const parts = trimmed.split('+').map((t) => t.trim())
  const main = parts.pop() ?? ''
  return { rawMods: parts, main }
}

/**
 * Whether `accel` is a shape Metis is willing to bind globally: at least one real modifier (a bare key
 * would fire on ordinary typing), a main key that is not itself a modifier, and no reserved navigation key.
 */
export function isSafeAccelerator(accel: string): boolean {
  const parsed = splitAccelerator(accel)
  if (!parsed) return false
  const main = parsed.main.toLowerCase()
  if (!main || MODIFIERS.has(main) || RESERVED_KEYS.has(main)) return false
  if (parsed.rawMods.length === 0) return false
  return parsed.rawMods.every((p) => MODIFIERS.has(p.toLowerCase()))
}

/** With one modifier, these are the usual editing and window commands of other programs. */
const COMMON_KEYS = new Set([...'acvxzysqwnopftrhm', ','])

/**
 * Why the Settings recorder does not take `accel`, or null when it does. A global binding takes the keys away
 * from every program while Métis runs. Only new recordings are checked: a stored binding keeps working.
 */
export function shortcutRefusal(accel: string, platform: NodeJS.Platform): string | null {
  const parsed = splitAccelerator(accel)
  if (!parsed) return null
  const key = parsed.main.toLowerCase()
  const mods = parsed.rawMods.map((m) => canonicalModifierKey(m, platform === 'darwin'))
  // Command with Q quits, and with Shift logs out: naming a modifier to add would lead from one to the other.
  if (platform === 'darwin' && key === 'q' && mods.includes('cmd') && (mods.length === 1 || mods.includes('shift')))
    return 'macOS uses Command with Q to quit and log out. Choose another key.'
  if (mods.length !== 1) return null
  const [mod] = mods
  if (mod === 'shift') {
    if (key.length !== 1 && key !== 'space') return null
    const add = platform === 'darwin' ? 'Command, Control or Option' : 'Ctrl or Alt'
    return `Shift with this key is ordinary typing. Add ${add}.`
  }
  const taken = COMMON_KEYS.has(key) || (mod === 'alt' && key === 'f4') || (mod === 'cmd' && key === 'space')
  return taken ? 'Other programs use this combination. Add a second modifier key, such as Shift.' : null
}

function canonicalModifierKey(tok: string, isMac: boolean): string {
  const lower = tok.toLowerCase()
  if (isMac) {
    if (
      lower === 'command' ||
      lower === 'cmd' ||
      lower === 'commandorcontrol' ||
      lower === 'cmdorctrl' ||
      lower === 'super' ||
      lower === 'meta'
    ) {
      return 'cmd'
    }
    if (lower === 'control' || lower === 'ctrl') return 'ctrl'
    if (lower === 'alt' || lower === 'option') return 'alt'
    return lower
  }
  if (lower === 'control' || lower === 'ctrl' || lower === 'commandorcontrol' || lower === 'cmdorctrl') {
    return 'ctrl'
  }
  if (lower === 'alt' || lower === 'option') return 'alt'
  if (lower === 'super' || lower === 'meta') return 'super'
  return lower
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
  const parsed = splitAccelerator(trimmed)
  if (!parsed || !parsed.main) return trimmed
  const rawMods = parsed.rawMods.filter(Boolean)
  if (rawMods.length === 0) return trimmed
  const main = parsed.main
  const isMac = platform === 'darwin'
  const out: string[] = []
  const seen = new Set<string>()
  const add = (tok: string): void => {
    const key = canonicalModifierKey(tok, isMac)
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
