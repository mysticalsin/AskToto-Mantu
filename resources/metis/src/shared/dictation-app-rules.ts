/**
 * Per-app dictation rules (simple): "Paste instead of type in these apps". Pure.
 *
 * Typing goes through the focused field's accessibility value, which is slow in a few apps (Office on Windows, some
 * terminals). For those the person can list the app and Métis pastes the words instead, keeping the clipboard promise:
 * the clipboard is put back only if nothing else changed it, and the insert mode "never paste" overrides the list.
 *
 * An entry is an app's identity as the platform reports it: a macOS bundle id (`com.microsoft.Word`) or a Windows process
 * name (`WINWORD`, with or without `.exe`). To make typing it easy an entry may also be just the last part of a bundle id (`Word`) or a process
 * name without `.exe`. Matching ignores case and never matches part of a word. Empty by default: no app changes.
 */

export const DICTATION_PASTE_APPS_MAX = 50
export const DICTATION_PASTE_APP_MAX_CHARS = 120

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200E\u200F\u202A-\u202E\u2066-\u2069]/

/** A clean list: trimmed, no blanks, controls or oversize entries, de-duplicated ignoring case, capped. */
export function normalizePasteApps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (value.length === 0 || value.length > DICTATION_PASTE_APP_MAX_CHARS || CONTROL.test(value)) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
    if (out.length >= DICTATION_PASTE_APPS_MAX) break
  }
  return out
}

/** Lower case, without the Windows adapter's `win:` prefix and without `.exe`, so `WINWORD`, `winword.exe` and `win:WINWORD` agree. */
const stripExe = (value: string): string =>
  value
    .toLowerCase()
    .replace(/^win:/, '')
    .replace(/\.exe$/, '')

/** Whether `appId` (a bundle id or a process name) is on the list. */
export function pasteInsteadForApp(rules: readonly string[], appId: string): boolean {
  const app = stripExe(appId.trim())
  if (app.length === 0) return false
  return rules.some((rule) => {
    const wanted = stripExe(rule.trim())
    if (wanted.length === 0) return false
    return app === wanted || (!wanted.includes('.') && app.endsWith(`.${wanted}`))
  })
}

/** The stored list, normalized. Absent means empty. */
export function resolveDictationPasteApps(stored: { pasteInApps?: unknown } | undefined): string[] {
  return normalizePasteApps(stored?.pasteInApps)
}
