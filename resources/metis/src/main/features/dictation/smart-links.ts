/**
 * R14: Spoken Smart Links & Voice Snippets Expansion.
 *
 * Pure deterministic longest-match-first, case-insensitive word-boundary expansion:
 *  - Expands `smartLinks` to `[label](url)` after strictly validating the URL protocol (`https:`, `http:`, `mailto:`).
 *    Rejects dangerous schemes (`javascript:`, `data:`, `vbscript:`, `file:`, etc.).
 *  - Expands `voiceSnippets` to `expansion`.
 *  - Never corrupts already-formatted Markdown links (`[...](...)`), bare URLs, or inline code spans.
 */
import type { SmartLinkRule, VoiceSnippetRule } from '@shared/dictation-options'

export interface SmartLinksAndSnippetsOptions {
  readonly smartLinks?: readonly SmartLinkRule[]
  readonly voiceSnippets?: readonly VoiceSnippetRule[]
}

interface ReplacementRule {
  readonly trigger: string
  readonly replacement: string
}

interface Span {
  readonly start: number
  readonly end: number
}

const ALLOWED_PROTOCOLS = new Set(['https:', 'http:', 'mailto:'])
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/

const PROTECTED_PATTERNS: readonly RegExp[] = [
  // Existing Markdown links: [label](url)
  /\[[^\]]+\]\([^)\s]+(?:\s+"[^"]*")?\)/g,
  // Inline code spans: `code`
  /`[^`]+`/g,
  // Bare URLs and mailto links
  /https?:\/\/[^\s<>)"']+/gi,
  /mailto:[^\s<>)"']+/gi
]

/** Strictly allows only `https:`, `http:`, and `mailto:` URLs; rejects `javascript:`, `data:`, `file:`, etc. */
export function isSafeSmartLinkUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase())
  } catch {
    return false
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeMarkdownLabel(label: string): string {
  return label.replace(/[[\]]/g, (ch) => `\\${ch}`)
}

function findProtectedSpans(text: string): Span[] {
  const spans: Span[] = []
  for (const pattern of PROTECTED_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      spans.push({ start, end: start + match[0].length })
    }
  }
  return spans
}

function overlapsAny(start: number, end: number, spans: readonly Span[]): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) return true
  }
  return false
}

export function expandSmartLinksAndSnippets(
  text: string,
  options: SmartLinksAndSnippetsOptions
): string {
  if (!text) return text

  const rules: ReplacementRule[] = []

  if (options.smartLinks) {
    for (const rule of options.smartLinks) {
      const trigger = rule.trigger.trim()
      const label = rule.label.trim()
      const url = rule.url.trim()
      if (!trigger || !label || !isSafeSmartLinkUrl(url)) continue
      rules.push({
        trigger,
        replacement: `[${escapeMarkdownLabel(label)}](${url})`
      })
    }
  }

  if (options.voiceSnippets) {
    for (const rule of options.voiceSnippets) {
      const trigger = rule.trigger.trim()
      const expansion = rule.expansion
      if (!trigger || !expansion.trim()) continue
      rules.push({ trigger, replacement: expansion })
    }
  }

  if (rules.length === 0) return text

  // Longest-match-first so multi-word triggers beat shorter sub-triggers.
  rules.sort((a, b) => b.trigger.length - a.trigger.length)

  const protectedSpans = findProtectedSpans(text)
  const chosen: Array<{ start: number; end: number; replacement: string }> = []

  for (const rule of rules) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escapeRegExp(rule.trigger)}(?![\\p{L}\\p{N}_])`,
      'giu'
    )
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      if (overlapsAny(start, end, protectedSpans)) continue
      if (overlapsAny(start, end, chosen)) continue
      chosen.push({ start, end, replacement: rule.replacement })
    }
  }

  if (chosen.length === 0) return text

  chosen.sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const item of chosen) {
    out += text.slice(cursor, item.start) + item.replacement
    cursor = item.end
  }
  out += text.slice(cursor)
  return out
}
