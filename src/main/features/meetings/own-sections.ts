/**
 * The person's own sections of a saved meeting that its summary does not hold, so the app can show them beside it:
 * the scratchpad, which is always outside the summary, and marked moments of a meeting that has no summary around them.
 */
import { OWN_SECTION, withOwnSections } from '@shared/own-sections'
import { onlyTicksDiffer } from './meeting-markers'

/**
 * The file about to be written (`updated`), with the person's own sections of `text` wherever the write cannot have
 * meant to drop them: a summary the app made, or a box ticked on a screen that never showed them.
 */
export function keepingOwnSections(text: string, updated: string, appMade: boolean, type: string | undefined): string {
  const kept = withOwnSections(text, updated)
  return appMade || onlyTicksDiffer(text, kept, type) ? kept : updated
}

export function ownSections(text: string, recap: string): string {
  const transcript = text.search(/^## Full transcript\b/m)
  const head = transcript === -1 ? text : text.slice(0, transcript)
  return (head.match(OWN_SECTION) ?? [])
    .map((section) => section.trim())
    .filter((section) => !recap.includes(section))
    .join('\n\n')
}
