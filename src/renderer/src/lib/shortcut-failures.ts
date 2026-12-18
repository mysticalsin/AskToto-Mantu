import type { ShortcutFailure } from '@shared/ipc'
import { displayAccelerator } from './keys'
import { SHORTCUT_LABELS } from './shortcut-labels'

/** Shortcuts tab, Keyboard shortcuts section: where the toast's button opens Settings (openSettings('shortcuts')). */
export const SHORTCUT_FAILURE_DESTINATION = 'Shortcuts → Keyboard shortcuts'

type FailureList = readonly ShortcutFailure[] | null | undefined

function listed(failures: FailureList): ShortcutFailure[] {
  if (!Array.isArray(failures)) return []
  const rows: ShortcutFailure[] = []
  for (const row of failures) {
    if (!row || typeof row !== 'object' || typeof row.action !== 'string') continue
    const accel = typeof row.accel === 'string' ? row.accel : ''
    rows.push({ action: row.action.trim(), accel })
  }
  return rows
}

/** Stable identity of a failure set, independent of order. */
function failureKey(failures: readonly ShortcutFailure[]): string {
  return failures
    .map((f) => `${f.action}\u0000${f.accel}`)
    .sort()
    .join('\u0001')
}

function actionName(action: string): string {
  const trimmed = action.trim()
  if (Object.prototype.hasOwnProperty.call(SHORTCUT_LABELS, trimmed)) {
    return SHORTCUT_LABELS[trimmed as keyof typeof SHORTCUT_LABELS]
  }
  return trimmed.length > 0 ? trimmed : 'A'
}

function namedFailure(row: ShortcutFailure, format: (accelerator: string) => string): string {
  const keys = format(row.accel).trim()
  const name = actionName(row.action)
  return keys.length > 0 ? `${name} shortcut ${keys}` : `${name} shortcut`
}

function failureSentence(named: string, extra: number): string {
  const where = `in ${SHORTCUT_FAILURE_DESTINATION}.`
  if (extra <= 0) {
    return `${named} is used by another app. Choose a different one ${where}`
  }
  const head = `${named} and ${extra} more are used by another app.`
  return `${head} Choose different ones ${where}`
}

/** The overlay toast copy for a failed registration (D10-5), or null when nothing failed. */
export function shortcutFailureMessage(
  failures: FailureList,
  format: (accelerator: string) => string = displayAccelerator
): string | null {
  const rows = listed(failures)
  const first = rows[0]
  if (!first) return null
  return failureSentence(namedFailure(first, format), rows.length - 1)
}

/** Returns the toast copy the first time a failure set is seen in this session and null afterwards. */
export function createShortcutFailureAnnouncer(
  format?: (accelerator: string) => string
): (failures: FailureList) => string | null {
  const seen = new Set<string>()
  return (failures) => {
    const rows = listed(failures)
    if (rows.length === 0) return null
    const key = failureKey(rows)
    if (seen.has(key)) return null
    seen.add(key)
    return shortcutFailureMessage(rows, format)
  }
}
