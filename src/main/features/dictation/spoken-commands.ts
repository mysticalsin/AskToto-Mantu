/**
 * V1: Spoken Structural Commands for the dictation text pipeline. Pure.
 *
 * Converts spoken layout commands (`new paragraph`, `new line`, `bullet point`, etc.)
 * into structural whitespace. A phrase is a command only when a pause (punctuation or an end of the text) stands on
 * at least one side of it; a 34-determiner preceding-word guard and a following `of` guard protect the rest.
 */

const PROSE_DETERMINERS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'each',
  'every',
  'any',
  'some',
  'no',
  'one',
  'single',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their',
  'whole',
  'entire',
  'another',
  'first',
  'second',
  'third',
  'last',
  'final',
  'previous',
  'extra',
  'per',
  'blank',
  'empty'
])

/** Longest-first alternation so multi-word bullet commands match before shorter prefixes. */
const SPOKEN_COMMAND_RE =
  /(?<![\p{L}\p{N}_-])(new\s+bullet\s+point|next\s+bullet\s+point|bullet\s+point|new\s+bullet|new\s+paragraph|next\s+paragraph|new\s+line|next\s+line|newline)(?![\p{L}\p{N}_-])/giu

const PRECEDING_WORD_RE = /([\p{L}]+)[ \t]+$/u
const FOLLOWING_OF_RE = /^[ \t]+of(?![\p{L}\p{N}_-])/iu
const PAUSE_BEFORE_RE = /(?:^|[.!?,;:…—\n])[ \t]*$/u
const PAUSE_AFTER_RE = /^[ \t]*(?:[.!?,;:…—\n]|$)/u
const SENTENCE_START_RE = /(?:^|[.!?…\n])[ \t]*$/u
const LOWERCASE_NEXT_RE = /^[ \t]+\p{Ll}/u

function commandReplacement(rawCommand: string): string {
  const normalized = rawCommand.toLowerCase().replace(/\s+/g, ' ').trim()
  switch (normalized) {
    case 'new paragraph':
    case 'next paragraph':
      return '\n\n'
    case 'new line':
    case 'next line':
    case 'newline':
      return '\n'
    case 'new bullet point':
    case 'next bullet point':
    case 'bullet point':
    case 'new bullet':
      return '\n- '
    default:
      return rawCommand
  }
}

function isGuardedProse(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start)
  const prevMatch = PRECEDING_WORD_RE.exec(before)
  if (prevMatch && PROSE_DETERMINERS.has((prevMatch[1] as string).toLowerCase())) {
    return true
  }
  const after = text.slice(end)
  if (FOLLOWING_OF_RE.test(after)) {
    return true
  }
  if (PAUSE_AFTER_RE.test(after)) return false
  // A sentence that merely opens with the phrase ("New line items were added.") carries on in lower case.
  if (SENTENCE_START_RE.test(before) && LOWERCASE_NEXT_RE.test(after)) return true
  return !PAUSE_BEFORE_RE.test(before)
}

function tidyCommandBoundaries(text: string): string {
  let out = text
  // Drop stranded commas/semicolons and trailing spaces directly before newlines.
  out = out.replace(/[ \t]*[,;]+[ \t]*(?=\n)/g, '')
  out = out.replace(/[ \t]+(?=\n)/g, '')
  // Drop stray punctuation immediately after a newline or bullet prefix.
  out = out.replace(/(\n- )[ \t]*[,.;:]+[ \t]*/g, '$1')
  out = out.replace(/(\n)(?!- )[ \t]*[,.;:]+[ \t]*/g, '$1')
  // Collapse excess horizontal spaces right after structural markers.
  out = out.replace(/(\n- )[ \t]+/g, '$1')
  out = out.replace(/(\n)(?!- )[ \t]+/g, '$1')
  // Collapse three or more consecutive newlines to a single paragraph break.
  out = out.replace(/\n{3,}/g, '\n\n')
  // Second pass catches stray punctuation exposed after newline collapsing.
  out = out.replace(/(\n- )[ \t]*[,.;:]+[ \t]*/g, '$1')
  out = out.replace(/(\n)(?!- )[ \t]*[,.;:]+[ \t]*/g, '$1')
  return out
}

/**
 * Converts spoken structural commands into newlines and Markdown bullets,
 * skipping prose phrases guarded by determiners or followed by `of`.
 */
export function applySpokenCommands(text: string): string {
  if (!text) return text

  let replaced = false
  const converted = text.replace(SPOKEN_COMMAND_RE, (match, _group: string, offset: number) => {
    const end = offset + match.length
    if (isGuardedProse(text, offset, end)) {
      return match
    }
    replaced = true
    return commandReplacement(match)
  })

  if (!replaced) return text
  return tidyCommandBoundaries(converted)
}
