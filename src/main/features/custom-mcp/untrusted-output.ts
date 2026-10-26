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

// C0 and C1 controls except tab and newline; bidi embeddings/overrides/isolates and marks; zero-width characters.
const HOSTILE = new RegExp(
  String.raw`[\u0000-\u0008\u000b-\u001f\u007f-\u009f؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]`,
  // Line above lists literal U+061C, U+180E, U+200B-200F, U+202A-202E, U+2060-2064, U+2066-2069 and U+FEFF.؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]`, //؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]`, //؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]`, //؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]`,
  'g'
)
//؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g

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
    const cleaned = prefix.replace(HOSTILE, '').replace(/\r\n?/g, '\n')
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
    block: quoteAsData(contextRecord('connector', input.text), `${input.label}/${input.tool}`),
    provenance: { serverId: input.serverId, tool: input.tool, effect: 'read', fetchedAt: input.fetchedAt }
  }
}
