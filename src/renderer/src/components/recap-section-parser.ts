/**
 * Structured parser for call-summary sections (Key Q&A, Action items / Next steps, Tags, and bullets).
 * Tolerates both the structured pipe format emitted by Métis prompts ("- Q: ... | A: ...",
 * "- Deliverable | Owner: Name | Due: Date") and legacy/imported markdown ("(Owner)", "- Owner",
 * multi-line Q/A, French labels, and bare prose) without ever dropping text.
 */
import { saysNothing } from '@shared/recap-nothing'
import { stripCitations } from '@shared/recap-owner-evidence'

export type RecapSectionKind = 'qa' | 'action' | 'tags' | 'default'

export interface ParsedQaItem {
  kind: 'qa'
  question: string
  answer: string
  unresolved: boolean
}

export interface ParsedPlainItem {
  kind: 'plain'
  text: string
}

export type RecapQaEntry = ParsedQaItem | ParsedPlainItem

export interface ParsedActionItem {
  task: string
  owner: string | null
  due: string | null
  initialDone: boolean
}

function foldHeading(heading: string): string {
  return heading.trim().normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase()
}

const QA_HEADINGS = new Set([
  'key q&a',
  'key qa',
  'q&a',
  'questions and answers',
  'audience questions',
  'questions-reponses',
  'questions-reponses cles',
  'questions et reponses',
  'questions et reponses cles'
])

const ACTION_HEADINGS = new Set([
  'action items',
  'action item',
  'next steps',
  'follow-ups',
  'follow ups',
  'follow-ups promised',
  'actions',
  'actions a mener',
  "points d'action",
  "elements d'action",
  'prochaines etapes',
  'etapes suivantes',
  'commitment',
  'commitments'
])

const TAG_HEADINGS = new Set(['tags', 'etiquettes', 'mots-cles', 'mots cles'])

const HIDDEN_RECAP_HEADINGS = new Set(['notable quotes', 'citations notables', 'citations marquantes'])

/** True for deprecated/noisy recap sections that should never be rendered in the UI. */
export function isHiddenRecapSection(heading: string): boolean {
  return HIDDEN_RECAP_HEADINGS.has(foldHeading(heading))
}

/** Remove deprecated markdown sections (e.g. "## Notable quotes") while keeping all other sections untouched. */
export function stripHiddenRecapSections(text: string): string {
  const markdown = stripCitations(text)
  if (!markdown || !/^#{1,3}[ \t]+/m.test(markdown)) return markdown
  const matches = [...markdown.matchAll(/^(#{1,3})[ \t]+([^\n]+)$/gm)]
  if (matches.length === 0) return markdown
  let changed = false
  const parts: string[] = []
  let cursor = 0
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]
    const start = match.index ?? 0
    const rawTitle = match[2].trim()
    const colon = rawTitle.search(/[:：]/)
    const title = (colon > 0 ? rawTitle.slice(0, colon) : rawTitle).trim()
    if (!isHiddenRecapSection(title)) continue
    changed = true
    const level = match[1].length
    let end = markdown.length
    for (let j = i + 1; j < matches.length; j += 1) {
      if (matches[j][1].length <= level) {
        end = matches[j].index ?? markdown.length
        break
      }
    }
    if (start > cursor) parts.push(markdown.slice(cursor, start))
    cursor = end
  }
  if (!changed) return markdown
  if (cursor < markdown.length) parts.push(markdown.slice(cursor))
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function classifyRecapSection(heading: string): RecapSectionKind {
  const key = foldHeading(heading)
  if (QA_HEADINGS.has(key)) return 'qa'
  if (ACTION_HEADINGS.has(key)) return 'action'
  if (TAG_HEADINGS.has(key)) return 'tags'
  return 'default'
}

export function isEmptyRecapBody(body: string): boolean {
  return saysNothing(body.trim())
}

const UNRESOLVED_RE =
  /^(?:unanswered|unresolved|pending|tbd|open|not answered|no answer|still open|waiting on|to be confirmed|non repondu|en suspens|a confirmer)\b/i

function looksUnresolved(answer: string): boolean {
  return UNRESOLVED_RE.test(foldHeading(answer.replace(/^\*\*|\*\*$/g, '').trim()))
}

const BULLET_PREFIX_RE = /^\s*(?:[-*•]|\d+[.)])\s+/
const Q_LABEL_RE = /^(?:\*\*)?(?:Q|Question)(?:\*\*)?\s*[:：]\s*(?:\*\*)?/i
const A_LABEL_RE = /^(?:\*\*)?(?:A|R|Answer|Reponse|Réponse)(?:\*\*)?\s*[:：]\s*(?:\*\*)?/i

function cleanField(raw: string): string {
  return raw
    .trim()
    .replace(/^\*\*|\*\*$/g, '')
    .trim()
}

function splitSingleLineQa(line: string): ParsedQaItem | null {
  const stripped = line.replace(BULLET_PREFIX_RE, '').trim()
  if (!stripped) return null

  // 1) Structured pipe format: "Q: ... | A: ..." or "... | A: ..."
  const pipeMatch = stripped.match(/^(.*?)\s*\|\s*(?:\*\*)?(?:A|R|Answer|Reponse|Réponse)(?:\*\*)?\s*[:：]\s*(.+)$/i)
  if (pipeMatch) {
    const question = cleanField(pipeMatch[1].replace(Q_LABEL_RE, ''))
    const answer = cleanField(pipeMatch[2])
    if (question && answer) {
      return { kind: 'qa', question, answer, unresolved: looksUnresolved(answer) }
    }
  }

  // 2) Explicit Q: ... (separator) A: ... on one line. The question starts at the first character that is not a
  // blank, and cleanField takes off the blanks behind it: read any other way, a long run of blanks holds the window up.
  const inlineQa = stripped.match(
    /^(?:\*\*)?(?:Q|Question)(?:\*\*)?\s*[:：]\s*(\S.*?)[—–\s-]\s*(?:\*\*)?(?:A|R|Answer|Reponse|Réponse)(?:\*\*)?\s*[:：]\s*(.+)$/i
  )
  if (inlineQa) {
    const question = cleanField(inlineQa[1])
    const answer = cleanField(inlineQa[2])
    if (question && answer) {
      return { kind: 'qa', question, answer, unresolved: looksUnresolved(answer) }
    }
  }

  // 3) Question ending with "?" followed by answer text (e.g. "**What is the SLA?** 99.9% uptime." or "What is the SLA? -> 99.9%.")
  const qMark = stripped.match(/^(.+?\?)\*{0,2}\s*(?:(?:->|=>|→|[—–-])\s*)?(.+)$/)
  if (qMark) {
    const question = cleanField(qMark[1].replace(Q_LABEL_RE, ''))
    const answer = cleanField(qMark[2].replace(A_LABEL_RE, ''))
    if (question.length >= 4 && answer.length >= 2) {
      return { kind: 'qa', question, answer, unresolved: looksUnresolved(answer) }
    }
  }

  return null
}

const TABLE_SEPARATOR_CELL_RE = /^:?-{2,}:?$/

function splitTableRowCells(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cells = stripped.split('|').map((c) => c.trim())
  return cells.length >= 2 ? cells : null
}

function isTableSeparatorRow(line: string): boolean {
  const cells = splitTableRowCells(line)
  return cells !== null && cells.every((c) => TABLE_SEPARATOR_CELL_RE.test(c))
}

/** True when a markdown section body contains a GFM pipe table (header + separator row). */
export function containsMarkdownTable(body: string): boolean {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (splitTableRowCells(lines[i]) && isTableSeparatorRow(lines[i + 1])) return true
  }
  return false
}

function parseMarkdownPipeTable(body: string): { headers: string[]; rows: string[][] } | null {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  for (let i = 0; i < lines.length - 1; i += 1) {
    const headers = splitTableRowCells(lines[i])
    if (!headers || !isTableSeparatorRow(lines[i + 1])) continue
    const rows: string[][] = []
    for (let j = i + 2; j < lines.length; j += 1) {
      const cells = splitTableRowCells(lines[j])
      if (!cells) break
      if (isTableSeparatorRow(lines[j])) continue
      rows.push(cells)
    }
    if (rows.length > 0) return { headers, rows }
  }
  return null
}

/** Parse a Key Q&A section body into structured Q&A cards, preserving unrecognized lines verbatim. */
export function parseQaEntries(body: string): RecapQaEntry[] {
  const table = parseMarkdownPipeTable(body)
  if (table) {
    const foldedHeaders = table.headers.map((h) => foldHeading(h))
    let qCol = foldedHeaders.findIndex((h) => /question|sujet|topic|^q$/.test(h))
    let aCol = foldedHeaders.findIndex((h) => /answer|reponse|decision|synthese|^a$|^r$/.test(h))
    if (qCol === -1) qCol = 0
    if (aCol === -1 || aCol === qCol) aCol = qCol === 0 ? 1 : 0
    const parsedRows: RecapQaEntry[] = []
    for (const row of table.rows) {
      const q = cleanField((row[qCol] ?? '').replace(Q_LABEL_RE, ''))
      const a = cleanField((row[aCol] ?? '').replace(A_LABEL_RE, ''))
      if (q && a) parsedRows.push({ kind: 'qa', question: q, answer: a, unresolved: looksUnresolved(a) })
      else if (q || a) parsedRows.push({ kind: 'plain', text: q || a })
    }
    if (parsedRows.length > 0) return parsedRows
  }
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const out: RecapQaEntry[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const current = lines[i]
    const single = splitSingleLineQa(current)
    if (single) {
      out.push(single)
      continue
    }

    const stripped = current.replace(BULLET_PREFIX_RE, '').trim()
    const next = lines[i + 1]?.replace(BULLET_PREFIX_RE, '').trim() ?? ''

    // Multi-line Q followed by A on the next line
    if (next && (Q_LABEL_RE.test(stripped) || stripped.endsWith('?')) && A_LABEL_RE.test(next)) {
      const question = cleanField(stripped.replace(Q_LABEL_RE, ''))
      const answer = cleanField(next.replace(A_LABEL_RE, ''))
      if (question && answer) {
        out.push({ kind: 'qa', question, answer, unresolved: looksUnresolved(answer) })
        i += 1
        continue
      }
    }

    // Continuation line attached to previous Q&A answer (when indented/unbulleted plain text follows a Q&A)
    if (
      !BULLET_PREFIX_RE.test(current) &&
      !Q_LABEL_RE.test(stripped) &&
      out.length > 0 &&
      out[out.length - 1].kind === 'qa'
    ) {
      const prev = out[out.length - 1] as ParsedQaItem
      prev.answer = `${prev.answer} ${cleanField(stripped.replace(A_LABEL_RE, ''))}`.trim()
      prev.unresolved = looksUnresolved(prev.answer)
      continue
    }

    out.push({ kind: 'plain', text: stripped })
  }

  return out
}

const OWNER_TAG_RE =
  /^(?:\*\*)?(?:Owner|Responsable|Proprietaire|Propriétaire|Assigned|Assignee)(?:\*\*)?\s*[:：]\s*(.+)$/i
const DUE_TAG_RE = /^(?:\*\*)?(?:Due|Deadline|By|Date|Echeance|Échéance|Pour|Avant)(?:\*\*)?\s*[:：]\s*(.+)$/i
const EMPTY_META_RE = /^(?:none|n\/a|tbd|unassigned|non defini|non défini|aucun(?:e)?|-|—)$/i

function normalizeMeta(value: string | null): string | null {
  if (!value) return null
  const clean = cleanField(value)
    .replace(/[.,;]+$/, '')
    .trim()
  if (!clean || EMPTY_META_RE.test(foldHeading(clean))) return null
  return clean
}

function splitTrailingDue(text: string): { task: string; due: string | null } {
  const match = text.match(/^(.*\S)\s+(?:by|before|due|d'ici|avant(?:\s+le)?)\s+([A-Z0-9][^.,;]{1,36})\.?$/i)
  if (!match) return { task: text, due: null }
  const due = normalizeMeta(match[2])
  if (!due) return { task: text, due: null }
  return { task: match[1].trim(), due }
}

/**
 * Parse an Action items / Next steps section body into concrete task items with optional owner and due badges.
 * Bare non-bulleted lines without explicit pipe metadata preserve their exact text so lossless tests and
 * legacy single-sentence notes never drop characters.
 */
export function parseActionItems(body: string): ParsedActionItem[] {
  const table = parseMarkdownPipeTable(body)
  if (table) {
    const folded = table.headers.map((h) => foldHeading(h))
    const idxCol = folded.findIndex((h) => h === '#' || h === 'no' || h === 'num' || h === 'id')
    const ownerCol = folded.findIndex((h) => /owner|responsable|proprietaire|assignee|qui|who/.test(h))
    const dueCol = folded.findIndex((h) => /due|deadline|date|echeance|quand|when|by/.test(h))
    const prioCol = folded.findIndex((h) => /priority|priorite|statut|status/.test(h))
    let taskCol = folded.findIndex((h) => /task|tache|action|deliverable|livrable|item|description|quoi|what/.test(h))
    if (taskCol === -1) {
      taskCol = folded.findIndex((_, i) => i !== idxCol && i !== ownerCol && i !== dueCol && i !== prioCol)
    }
    if (taskCol !== -1) {
      const parsed: ParsedActionItem[] = []
      for (const row of table.rows) {
        let task = cleanField(row[taskCol] ?? '')
        if (!task) continue
        const owner = ownerCol >= 0 ? normalizeMeta(row[ownerCol] ?? null) : null
        let due = dueCol >= 0 ? normalizeMeta(row[dueCol] ?? null) : null
        const prio = prioCol >= 0 ? normalizeMeta(row[prioCol] ?? null) : null
        if (prio) task = `${task} (${prio})`
        if (!due) {
          const split = splitTrailingDue(task)
          if (split.due) {
            task = split.task
            due = split.due
          }
        }
        parsed.push({ task, owner, due, initialDone: false })
      }
      if (parsed.length > 0) return parsed.filter((item) => !saysNothing(item.task))
    }
  }
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const items: ParsedActionItem[] = []

  for (const rawLine of lines) {
    const hasBullet = BULLET_PREFIX_RE.test(rawLine)
    let line = rawLine.replace(BULLET_PREFIX_RE, '').trim()
    let initialDone = false

    const checkbox = line.match(/^\[([ xX✓])\]\s+(.+)$/)
    if (checkbox) {
      initialDone = checkbox[1] !== ' '
      line = checkbox[2].trim()
    }
    if (!line) continue

    // 1) Structured pipe format: "Task | Owner: Name | Due: Date"
    if (line.includes('|')) {
      const parts = line
        .split('|')
        .map((p) => p.trim())
        .filter(Boolean)
      let task = parts[0] ?? ''
      let owner: string | null = null
      let due: string | null = null
      const extra: string[] = []
      for (const part of parts.slice(1)) {
        const om = part.match(OWNER_TAG_RE)
        if (om) {
          owner = normalizeMeta(om[1])
          continue
        }
        const dm = part.match(DUE_TAG_RE)
        if (dm) {
          due = normalizeMeta(dm[1])
          continue
        }
        extra.push(part)
      }
      if (extra.length > 0) task = `${task} (${extra.join(', ')})`
      if (!due) {
        const split = splitTrailingDue(task)
        if (split.due) {
          task = split.task
          due = split.due
        }
      }
      items.push({ task: cleanField(task), owner, due, initialDone })
      continue
    }

    // Bare non-bulleted line without pipe metadata: keep text verbatim so lossless prose stays intact.
    if (!hasBullet && !checkbox) {
      items.push({ task: line, owner: null, due: null, initialDone })
      continue
    }

    let task = line
    let owner: string | null = null
    let due: string | null = null

    // 2) Leading bold owner: "**Sarah Chen**: Send the signed MSA by Friday"
    const leadingOwner = task.match(/^\*\*([^*]{2,40})\*\*\s*[:：]\s*(.+)$/)
    if (leadingOwner) {
      owner = normalizeMeta(leadingOwner[1])
      task = leadingOwner[2].trim()
    }

    // 3) Trailing due before/after owner ("Confirm emails (Marc) by Tuesday" OR "Confirm emails by Tuesday (Marc)")
    const earlyDue = splitTrailingDue(task)
    if (earlyDue.due) {
      task = earlyDue.task
      due = earlyDue.due
    }

    // 4) Trailing parenthetical owner/due: "Send MSA (Sarah Chen, by Friday)" or "Send MSA (Sarah Chen)"
    if (!owner) {
      const paren = task.match(/^(.*?\S)\s*\(([^()]{2,50})\)\.?$/)
      if (paren) {
        const inner = paren[2].trim()
        const commaDue = inner.match(/^([^,]+),\s*(?:due|by|before|pour|avant)?\s*(.+)$/i)
        if (commaDue) {
          owner = normalizeMeta(commaDue[1].replace(/^owner\s*[:：]\s*/i, ''))
          due = due ?? normalizeMeta(commaDue[2])
        } else {
          owner = normalizeMeta(inner.replace(/^owner\s*[:：]\s*/i, ''))
        }
        task = paren[1].trim()
      }
    }

    // 5) Trailing dash owner on bulleted lines: "- Send MSA by Tuesday — Alex"
    if (!owner) {
      const dash = task.match(/^(.*\S)\s+[—–-]\s+([A-ZÀ-ÖØ-Ý][A-Za-zÀ-ÖØ-öø-ÿ0-9 .'-]{1,36})\.?$/)
      if (dash) {
        owner = normalizeMeta(dash[2])
        task = dash[1].trim()
      }
    }

    if (!due) {
      const split = splitTrailingDue(task)
      if (split.due) {
        task = split.task
        due = split.due
      }
    }

    items.push({ task: cleanField(task), owner, due, initialDone })
  }

  return items.filter((item) => !saysNothing(item.task))
}

const ITEM_MARK_RE = /^(\s*(?:(?:[-*•]|\d+[.)])\s+)?)(\[[ xX✓]\](?=\s+\S))?/
const FENCE_RE = /^\s*(?:[-*•]\s+)?(?:```|~~~)/

function markItemLine(line: string, done: boolean): string {
  return line.replace(ITEM_MARK_RE, (all, lead: string, box?: string) => {
    if (!box) return done ? `${lead}[x] ` : all
    return (box[1] !== ' ') === done ? all : `${lead}[${done ? 'x' : ' '}]`
  })
}

/**
 * Set the box of the n-th action item, counted across the action sections in the order they are written, as
 * `parseActionItems` counts them. Every other character stays. A table row, or a missing item, changes nothing.
 */
export function setRecapActionDone(markdown: string, index: number, done: boolean): string {
  const headings = [...markdown.matchAll(/^##[ \t]+([^\n]+)$/gm)]
  let left = index
  for (let i = 0; i < headings.length && left >= 0; i += 1) {
    const match = headings[i]!
    const raw = match[1]!.trim()
    const colon = raw.search(/[:：]/)
    if (classifyRecapSection((colon > 0 ? raw.slice(0, colon) : raw).trim()) !== 'action') continue
    const start = match.index! + (colon > 0 ? match[0].search(/[:：]/) + 1 : match[0].length)
    const end = headings[i + 1]?.index ?? markdown.length
    const body = markdown.slice(start, end)
    if (isEmptyRecapBody(body)) continue
    if (containsMarkdownTable(body)) {
      left -= parseActionItems(body).length
      if (left < 0) return markdown
      continue
    }
    const lines = body.split('\n')
    let code = false
    for (let j = 0; j < lines.length; j += 1) {
      const fence = FENCE_RE.test(lines[j]!)
      if (fence) code = !code
      if (parseActionItems(lines[j]!).length === 0 || left-- > 0) continue
      if (fence || code) return markdown // a box there would be part of the code
      lines[j] = markItemLine(lines[j]!, done)
      return markdown.slice(0, start) + lines.join('\n') + markdown.slice(end)
    }
  }
  return markdown
}

export function parseTagsList(body: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of body.split(/[,\n]/)) {
    const clean = token
      .replace(BULLET_PREFIX_RE, '')
      .replace(/^["'“”#*\s]+|["'“”*\s]+$/g, '')
      .trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

const MAX_EDITABLE_TAGS = 12

/** Sanitize and deduplicate a tag list for saving back to `## Tags`. */
export function normalizeTagList(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of tags) {
    const clean = raw
      .replace(/[\r\n,[\]\\"'`]+/g, ' ')
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= MAX_EDITABLE_TAGS) break
  }
  return out
}

/**
 * Rewrite only the `## Tags` section of a recap markdown document, leaving every other section untouched.
 * If no `## Tags` section exists yet and `nextTags` is non-empty, inserts one right after `## Title` (or at the top).
 */
export function updateRecapTagsInMarkdown(markdown: string, nextTags: readonly string[]): string {
  const tags = normalizeTagList(nextTags)
  const tagLine = tags.join(', ')
  const headingMatches = [...markdown.matchAll(/^##[ \t]+([^\n]+)$/gm)]

  for (let i = 0; i < headingMatches.length; i += 1) {
    const match = headingMatches[i]!
    const raw = match[1]!.trim()
    const colon = raw.search(/[:：]/)
    const headingName = (colon > 0 ? raw.slice(0, colon) : raw).trim()
    if (classifyRecapSection(headingName) !== 'tags') continue

    const start = match.index!
    const end = headingMatches[i + 1]?.index ?? markdown.length
    const before = markdown.slice(0, start)
    const after = markdown.slice(end)
    if (!tagLine) {
      const joined = `${before.replace(/\n+$/, '')}${before.trim() && after.trim() ? '\n\n' : ''}${after.replace(/^\n+/, '')}`
      return joined.trim()
    }
    const replacement = `## ${headingName}\n${tagLine}${after ? '\n\n' : ''}`
    return `${before}${replacement}${after.replace(/^\n+/, '')}`.trim()
  }

  if (!tagLine) return markdown.trim()

  // Insert after ## Title if present, otherwise prepend cleanly.
  if (headingMatches.length > 0) {
    const first = headingMatches[0]!
    const rawFirst = first[1]!.trim()
    const colon = rawFirst.search(/[:：]/)
    const firstName = foldHeading((colon > 0 ? rawFirst.slice(0, colon) : rawFirst).trim())
    if (firstName === 'title' || firstName === 'titre') {
      const insertAt = headingMatches[1]?.index ?? markdown.length
      const before = markdown.slice(0, insertAt).replace(/\n+$/, '')
      const after = markdown.slice(insertAt).replace(/^\n+/, '')
      return `${before}\n\n## Tags\n${tagLine}${after ? `\n\n${after}` : ''}`.trim()
    }
  }
  const trimmed = markdown.trim()
  return trimmed ? `## Tags\n${tagLine}\n\n${trimmed}` : `## Tags\n${tagLine}`
}

export interface InlineSegment {
  text: string
  bold: boolean
}

/** Parse **bold** segments into safe React-renderable runs without innerHTML or leaking asterisks. */
export function parseInlineBold(text: string): InlineSegment[] {
  const parts: InlineSegment[] = []
  const re = /\*\*([^*]+)\*\*/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), bold: false })
    parts.push({ text: match[1], bold: true })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last), bold: false })
  return parts.length > 0 ? parts : [{ text, bold: false }]
}
