/** The retired text-command hotkey. Ask owns its chord. Voice actions and dictation do not use this key. */
export const RETIRED_COMMAND_SHORTCUT = 'metis-command'

/** Drop the retired shortcut from a parsed shortcuts map. Other keys, including empty ones, stay. */
export function dropRetiredCommandShortcut(shortcuts: Record<string, string>): Record<string, string> {
  if (!Object.hasOwn(shortcuts, RETIRED_COMMAND_SHORTCUT)) return shortcuts
  const next: Record<string, string> = {}
  for (const key of Object.keys(shortcuts)) {
    if (key !== RETIRED_COMMAND_SHORTCUT) next[key] = shortcuts[key]
  }
  return next
}

/**
 * Drop only `shortcuts.metis-command` from a raw settings file. A missing or non-object `shortcuts` value is
 * left as it is. The input is never mutated. The top-level `shortcuts` key stays, so this is not a `removes` entry.
 */
export function withoutRetiredCommandShortcut(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const shortcuts = raw.shortcuts
  if (shortcuts === null || typeof shortcuts !== 'object' || Array.isArray(shortcuts)) return { ...raw }
  if (!Object.hasOwn(shortcuts, RETIRED_COMMAND_SHORTCUT)) return { ...raw }
  const nextShortcuts: Record<string, unknown> = {}
  for (const key of Object.keys(shortcuts)) {
    if (key !== RETIRED_COMMAND_SHORTCUT) nextShortcuts[key] = (shortcuts as Record<string, unknown>)[key]
  }
  return { ...raw, shortcuts: nextShortcuts }
}
