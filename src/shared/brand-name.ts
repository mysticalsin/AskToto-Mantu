/**
 * User-facing product name. Electron's `app.getName()` falls back to `package.json`'s internal
 * `"name": "asktoto"` in packaged Windows builds (and `"asktoto-qa"` in QA builds). Any UI,
 * permission helper, notification, or client label must display "Métis" (or "Métis QA"), never
 * the internal package id.
 */
export function brandedAppName(rawName: string | null | undefined, qaIdentity = false): string {
  const trimmed = typeof rawName === 'string' ? rawName.trim() : ''
  if (!trimmed || /^asktoto$/i.test(trimmed) || /^m[eé]tis$/i.test(trimmed)) {
    return qaIdentity ? 'Métis QA' : 'Métis'
  }
  if (/^asktoto[-_\s]?qa$/i.test(trimmed) || /^m[eé]tis[-_\s]?qa$/i.test(trimmed)) {
    return 'Métis QA'
  }
  return trimmed
}
