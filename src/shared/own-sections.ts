/**
 * The person's own sections of a saved meeting: scratchpad notes and marked moments. A summary the app makes holds
 * neither, so a write must never take them with it.
 */
export const OWN_SECTION = /^## (?:Scratchpad notes|Marked moments)\r?\n\r?\n(?:- .*(?:\r?\n|$))+/gm

const TRANSCRIPT = /^## Full transcript\b/m

/**
 * `next` (a whole meeting file, or a summary alone) with every own section of `previous` whose heading neither it nor
 * `seen` holds, placed before the transcript. `seen` is the text a person edited from: what was in it and is gone now
 * was removed on purpose.
 */
export function withOwnSections(previous: string, next: string, seen = ''): string {
  const beforeTranscript = (text: string): string => {
    const at = text.search(TRANSCRIPT)
    return at === -1 ? text : text.slice(0, at)
  }
  const head = beforeTranscript(next)
  const lost = (beforeTranscript(previous).match(OWN_SECTION) ?? [])
    .map((section) => section.replace(/\r\n/g, '\n').trim())
    .filter((section) => {
      const heading = new RegExp(`^${section.slice(0, section.indexOf('\n'))}[ \\t]*\\r?$`, 'm')
      return !heading.test(head) && !heading.test(seen)
    })
  if (lost.length === 0) return next
  const kept = [head.trimEnd(), ...lost].filter(Boolean).join('\n\n')
  const tail = next.slice(head.length)
  return tail ? `${kept}\n\n${tail}` : kept
}
