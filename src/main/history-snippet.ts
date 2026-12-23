/** A search hit is read as text, so headings and emphasis marks are dropped. A slice can cut a pair in half. */
export function plainSnippet(raw: string): string {
  return raw
    .replace(/(^|\n)[ \t]{0,3}#{1,6}[ \t]+/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
