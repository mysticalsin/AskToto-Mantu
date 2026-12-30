/**
 * Turns the displayed recap markdown into a plain-text email: subject, then a body with the action items
 * first. Deterministic and local: no AI call, no network. Pure, so it is unit-tested without a DOM.
 */
import { classifyRecapSection, stripHiddenRecapSections } from '../recap-section-parser'

export interface RecapEmailMeta {
  title?: string
  date?: string
}

interface Section {
  heading: string | null
  /** An action section, or a subsection of one: these go first. */
  action: boolean
  /** `code` lines sat inside a fence and are kept as written. */
  lines: Array<{ text: string; code: boolean }>
}

// A closing run of # counts only after a space, so "Learn C#" keeps its #. The words start at the first character
// that is not a blank: a long run of blanks is read once. Blanks alone make a heading without words.
const HEADING_RE = /^(#{1,3})(?:[ \t]+((?![ \t]).+?)(?:[ \t]+#+)?[ \t]*|[ \t]{2,})$/
const FENCE_RE = /^\s*(```|~~~)/
const RULE_RE = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const TABLE_SEPARATOR_CELL_RE = /^:?-{2,}:?$/

// A web address, ending on a character that is not trailing punctuation or emphasis.
const URL_RE = /https?:\/\/[^\s<>()]*[^\s<>()*_~.,;:!?'"]/g
const URL_SLOT_RE = /\uE000(\d+)\uE001/g

/** Inline markdown to readable text. Underscores inside words (snake_case) are left alone. */
function plainInline(text: string): string {
  const urls: string[] = []
  return (
    text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, url: string) =>
        label === url ? url : `${label} (${url})`
      )
      .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
      // Park the addresses so the emphasis passes below never touch them: "/_draft_/" in a URL is not italics.
      .replace(URL_RE, (url) => `\uE000${urls.push(url) - 1}\uE001`)
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/(?<![A-Za-z0-9_])__(.+?)__(?![A-Za-z0-9_])/g, '$1')
      .replace(/(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/g, '$1')
      .replace(/(?<![A-Za-z0-9_])_(?!\s)(.+?)(?<!\s)_(?![A-Za-z0-9_])/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(URL_SLOT_RE, (slot, index: string) => urls[Number(index)] ?? slot)
  )
}

/** One markdown line to plain text. Returns null for lines that carry no content (rules, fences, table rules). */
function plainLine(raw: string): string | null {
  const line = raw.replace(/\t/g, '  ').trimEnd()
  if (RULE_RE.test(line)) return null
  const trimmed = line.trim()
  if (trimmed.startsWith('|')) {
    const cells = trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim())
    if (cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell))) return null
    return plainInline(cells.join(' | '))
  }
  const heading = line.match(/^\s*#{1,6}[ \t]+(.*)$/)
  if (heading) return plainInline(heading[1].replace(/[ \t]+#+[ \t]*$/, ''))
  const quote = line.match(/^\s*>+\s?(.*)$/)
  if (quote) return plainInline(quote[1])
  const bullet = line.match(/^(\s*)[-*+•]\s+(.*)$/)
  if (bullet) return `${bullet[1]}- ${plainInline(bullet[2])}`
  return plainInline(line)
}

function splitSections(markdown: string): Section[] {
  const lines = markdown.split(/\r\n|\r|\n/)
  const fences = lines.flatMap((line, index) => (FENCE_RE.test(line) ? [index] : []))
  // An unclosed fence is a formatting slip, not code to the end of the recap: drop its opening line.
  const strayFence = fences.length % 2 === 1 ? fences[fences.length - 1] : -1
  const sections: Section[] = [{ heading: null, action: false, lines: [] }]
  let inFence = false
  // Level of the open action heading: its deeper headings are its subsections. 0 when none is open.
  let actionLevel = 0
  lines.forEach((line, index) => {
    if (index === strayFence) return
    if (FENCE_RE.test(line)) {
      inFence = !inFence
      return
    }
    const match = inFence ? null : line.match(HEADING_RE)
    if (!match) {
      sections[sections.length - 1].lines.push({ text: line, code: inFence })
      return
    }
    const level = match[1].length
    const heading = (match[2] ?? '').trim()
    if (level <= actionLevel) actionLevel = 0
    const action = actionLevel > 0 || isActionHeading(heading)
    if (action && actionLevel === 0) actionLevel = level
    sections.push({ heading, action, lines: [] })
  })
  return sections
}

function isActionHeading(heading: string): boolean {
  const bare = plainInline(heading)
  const beforeColon = bare.split(/[:：]/)[0]
  return classifyRecapSection(bare) === 'action' || classifyRecapSection(beforeColon) === 'action'
}

/** Plain-text block for one section: its heading as written, then its body. Empty when there is nothing. */
function renderSection(section: Section): string {
  const body: string[] = []
  for (const { text, code } of section.lines) {
    const line = code ? text.replace(/\t/g, '  ').trimEnd() : plainLine(text)
    if (line === null) continue
    if (line.trim() === '' && (body.length === 0 || body[body.length - 1] === '')) continue
    body.push(line.trim() === '' ? '' : line)
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop()
  const heading = section.heading ? plainInline(section.heading) : null
  return [...(heading ? [heading] : []), ...body].join('\n')
}

// "Subject:" as the AI is asked to write it, or translated anyway, with or without bold marks.
const SUBJECT_LINE_RE =
  /^\s*\**\s*(?:subject|objet|asunto|assunto|oggetto|betreff|onderwerp|chủ đề|tiêu đề|主题|主題|主旨|件名|temat|тема|제목|الموضوع|ämne|emne|konu|subjek|perihal)\s*\**\s*[:：](.*)$/i

/**
 * An AI follow-up as mail fields: its opening subject line becomes the subject and leaves the body.
 * Without such a line the text is the body and the subject is the one given.
 */
export function followupMailFields(text: string, fallbackSubject: string): { subject: string; body: string } {
  const lines = text.split(/\r\n|\r|\n/)
  const first = lines.findIndex((line) => line.trim() !== '')
  const subject = lines[first]?.normalize('NFC').match(SUBJECT_LINE_RE)?.[1].replace(/\*\*/g, '').trim()
  if (!subject) return { subject: fallbackSubject, body: text }
  const rest = lines.slice(first + 1)
  while (rest.length > 0 && rest[0].trim() === '') rest.shift()
  return { subject, body: rest.join('\n') }
}

export function buildRecapEmail(markdown: string, meta: RecapEmailMeta = {}): { subject: string; body: string } {
  const title = meta.title?.trim() ?? ''
  const date = meta.date?.trim() ?? ''
  const label = title && date ? `${title} (${date})` : title || (date ? `Meeting (${date})` : '')

  const sections = splitSections(stripHiddenRecapSections(markdown))
  const rendered = (list: Section[]): string[] => list.map(renderSection).filter((text) => text.length > 0)
  const actions = rendered(sections.filter((s) => s.action))
  const others = rendered(sections.filter((s) => !s.action))

  const body = [...(label ? [label] : []), ...actions, ...others].join('\n\n').replace(/\n/g, '\r\n')
  return { subject: `Recap: ${label || 'Meeting'}`, body }
}
