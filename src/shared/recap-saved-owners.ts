/** An open Review holds the summary as it was written. Owners the saved file gained since are shown on its tasks. */
const OWNER = /^\**(?:owner|responsable)\**\s*:/i

const fields = (row: string): string[] => row.split('|').map((field) => field.trim())
const task = (row: string): string =>
  fields(row)
    .filter((field) => !OWNER.test(field))
    .join('|')

/** A task row takes the saved row's text only when the two differ in nothing but the owner. */
export function withSavedOwners(shown: string, saved: string | undefined): string {
  if (!saved) return shown
  // Null: two rows with the same words and different owners, so neither can be told from the other.
  const owned = new Map<string, string | null>()
  for (const line of saved.split('\n')) {
    const row = line.replace(/\r$/, '')
    if (!fields(row).some((field) => OWNER.test(field))) continue
    const key = task(row)
    owned.set(key, owned.has(key) && owned.get(key) !== row ? null : row)
  }
  return shown
    .split('\n')
    .map((row) => (/^\s*[-*] /.test(row) ? (owned.get(task(row)) ?? row) : row))
    .join('\n')
}

/**
 * What an editor saves: the draft, with the owners the meeting gained since it was opened on the rows the person
 * left alone. A row they changed, or an owner they removed, stays as typed.
 */
export function keepGainedOwners(draft: string, opened: string, current: string): string {
  if (opened === current) return draft
  const untouched = new Set(opened.split('\n'))
  return draft
    .split('\n')
    .map((row) => (untouched.has(row) ? withSavedOwners(row, current) : row))
    .join('\n')
}
