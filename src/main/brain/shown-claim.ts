/**
 * A stored role or company as a brief may print it. A looked-up or inferred value stays, labelled, so it never
 * reads like something said in a meeting. A value the user confirmed or a meeting stated is printed as it is.
 */
export function shownClaim(
  value: string | null | undefined,
  field: { state: string; source_file: string; confidence?: string } | undefined,
  max = 120
): string | null {
  const text = value?.trim()
  if (!text) return null
  let note = ''
  if (field?.state === 'extracted') {
    if (field.source_file === 'monid-linkedin') note = ' (from LinkedIn, not confirmed)'
    else if (field.confidence !== 'EXTRACTED') note = ' (not confirmed)'
  }
  return `${text.slice(0, max - note.length)}${note}`
}
