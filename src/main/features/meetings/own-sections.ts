/**
 * The person's own sections of a saved meeting that its summary does not hold, so the app can show them beside it:
 * the scratchpad, which is always outside the summary.
 */
const OWN_SECTION = /^## Scratchpad notes\r?\n\r?\n(?:- .*(?:\r?\n|$))+/gm

export function ownSections(text: string, recap: string): string {
  const transcript = text.search(/^## Full transcript\b/m)
  const head = transcript === -1 ? text : text.slice(0, transcript)
  return (head.match(OWN_SECTION) ?? [])
    .map((section) => section.trim())
    .filter((section) => !recap.includes(section))
    .join('\n\n')
}
