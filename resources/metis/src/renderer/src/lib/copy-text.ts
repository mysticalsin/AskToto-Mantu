/**
 * Copy exactly what the user is looking at (G55): the text goes to the clipboard verbatim (paragraph breaks, list
 * markers, indentation and trailing newlines untouched), and a failure is returned as a message, never swallowed.
 */
const INLINE_CODE = /(`[^`\n]+`)/
const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g
const BOLD = /\*\*(?=\S)(.+?)(?<=\S)\*\*/g
const ITALIC = /(?<![*\w])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![*\w])/g

/** Drops Markdown markers (headings, emphasis, backticks, link syntax) from an answer; fenced code stays as is. */
export function markdownToPlainText(text: string): string {
  let inFence = false
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        return line
      }
      if (inFence) return line
      return line
        .replace(/^(\s*)#{1,6}\s+/, '$1')
        .split(INLINE_CODE)
        .map((part, i) =>
          i % 2 ? part.slice(1, -1) : part.replace(LINK, '$1 ($2)').replace(BOLD, '$1').replace(ITALIC, '$1')
        )
        .join('')
    })
    .join('\n')
}

export async function copyText(
  text: string,
  clipboard: { writeText(text: string): Promise<void> }
): Promise<string | null> {
  try {
    await clipboard.writeText(text)
    return null
  } catch (e) {
    return `Copy failed: ${e instanceof Error ? e.message : String(e)}`
  }
}
