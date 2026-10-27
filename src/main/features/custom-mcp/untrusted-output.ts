import { contextRecord, quoteAsData } from '@shared/context-authority'

/** Tool output is UNTRUSTED data: cleaned, capped, tagged with its source, and quoted. It never speaks as the owner. */
export const TOOL_OUTPUT_PART_MAX = 4000
export const TOOL_OUTPUT_TOTAL_MAX = 8000

export interface SanitizedOutput {
  parts: string[]
  text: string
  bytesIn: number
  bytesOut: number
  truncated: boolean
}

export interface OutputProvenance {
  serverId: string
  tool: string
  effect: 'read'
  fetchedAt: number
}

// Unicode property classes, not a hand-written list: every control except tab and newline (\p{Cc}), every format
// character (\p{Cf}: bidi, zero-width, joiners, interlinear anchors, tag characters...), plus the invisible carriers that
// are not Cf: variation selectors (FE00-FE0F, E0100-E01EF, Mongolian 180B-180F), CGJ, Hangul fillers, the whole tag
// block (E0000-E007F, including its unassigned slots) and the braille blank. Source stays ASCII (escapes only).
const HOSTILE = new RegExp(
  String.raw`(?![\t\n])[\p{Cc}\p{Cf}\u{34F}\u{115F}\u{1160}\u{3164}\u{FFA0}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{180B}-\u{180F}\u{E0000}-\u{E007F}\u{2800}]`,
  'gu'
)
const LINE_BREAKS = /\r\n?|[\u{2028}\u{2029}]/gu

// Look-alike openers of a `context-data` tag (after NFKC folds full-width forms) and the HTML-entity spelling.
const LOOKALIKE_TAG = /(?:[<\u{2039}\u{FE64}]|&lt;)(\s*\/?\s*context[\W_]*data)/giu

/** Remove hostile characters and defuse tag look-alikes. Pure and uncapped: callers bound the length. */
function cleanText(raw: string): string {
  const stripped = raw.replace(LINE_BREAKS, '\n').replace(HOSTILE, '')
  return stripped.normalize('NFKC').replace(HOSTILE, '').replace(LOOKALIKE_TAG, '\u{2039}$1')
}

/** Cut at `max` UTF-16 units without leaving half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 1)
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max)
}

export function sanitizeToolOutput(rawParts: readonly unknown[]): SanitizedOutput {
  let bytesIn = 0
  let used = 0
  let truncated = false
  const parts: string[] = []
  for (const raw of rawParts) {
    if (typeof raw !== 'string') continue
    bytesIn += Buffer.byteLength(raw, 'utf8')
    if (used >= TOOL_OUTPUT_TOTAL_MAX) {
      truncated = true
      continue
    }
    // Look at a bounded prefix only: a huge part is never scanned in full.
    const prefix = raw.length > TOOL_OUTPUT_PART_MAX * 4 ? raw.slice(0, TOOL_OUTPUT_PART_MAX * 4) : raw
    const cleaned = cleanText(prefix)
    const room = Math.min(TOOL_OUTPUT_PART_MAX, TOOL_OUTPUT_TOTAL_MAX - used)
    const kept = cut(cleaned, room)
    if (kept.length < cleaned.length || prefix.length < raw.length) truncated = true
    if (kept.length === 0) continue
    parts.push(kept)
    used += kept.length
  }
  const text = parts.join('\n')
  return { parts, text, bytesIn, bytesOut: parts.reduce((n, p) => n + Buffer.byteLength(p, 'utf8'), 0), truncated }
}

/** The only way custom MCP output reaches a prompt: connector data, labelled with its source. */
export function renderToolOutput(input: {
  serverId: string
  label: string
  tool: string
  text: string
  fetchedAt: number
}): { block: string; provenance: OutputProvenance } {
  return {
    // Exported on its own, so it never trusts that the caller sanitised: strip and defuse again (idempotent).
    block: quoteAsData(
      contextRecord('connector', cleanText(cut(input.text, TOOL_OUTPUT_TOTAL_MAX * 2))),
      `${input.label}/${input.tool}`
    ),
    provenance: { serverId: input.serverId, tool: input.tool, effect: 'read', fetchedAt: input.fetchedAt }
  }
}
