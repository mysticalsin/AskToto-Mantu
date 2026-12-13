/**
 * R13: Highlight-and-Speak Selection Transform.
 *
 * Transforms currently selected text in any app from a spoken command.
 * Common formatting commands execute via zero-latency deterministic local fast-paths;
 * semantic commands (`"make this shorter"`, `"translate to French"`, `"more formal"`) delegate
 * to an optional async `llmTransform` port with a strict prompt contract and preservation guard.
 */

export type SelectionLocalAction =
  | 'uppercase'
  | 'lowercase'
  | 'title_case'
  | 'bullet_list'
  | 'remove_line_breaks'
  | 'trim_whitespace'
  | 'quote'
  | 'code_block'

export type ParsedSelectionCommand =
  | { readonly kind: 'local'; readonly action: SelectionLocalAction; readonly normalizedInstruction: string }
  | { readonly kind: 'semantic'; readonly instruction: string }

export interface SelectionLlmRequest {
  readonly systemPrompt: string
  readonly userPrompt: string
  readonly selection: string
  readonly instruction: string
  readonly beforeContext?: string
  readonly afterContext?: string
}

export interface SelectionTransformParams {
  readonly selection: string
  readonly instruction: string
  readonly beforeContext?: string
  readonly afterContext?: string
  readonly llmTransform?: (request: SelectionLlmRequest) => Promise<string>
}

export type SelectionTransformResult =
  | {
      readonly ok: true
      readonly text: string
      readonly mode: 'local'
      readonly action: SelectionLocalAction
    }
  | {
      readonly ok: true
      readonly text: string
      readonly mode: 'semantic'
    }
  | {
      readonly ok: false
      readonly reason: 'empty_input' | 'llm_unavailable' | 'llm_error' | 'transform_rejected'
      readonly text: string
      readonly mode: 'none' | 'semantic'
    }

const LEAD_FILLER_RE =
  /^(?:please\s+|can you\s+|could you\s+)?(?:(?:make|turn|convert|format|change|put)\s+(?:this|it|that|the selection)?\s*(?:into|to|in|as)?\s*)?/i
const TRAIL_PUNCT_RE = /[.!?;:,]+$/g

const LOCAL_PATTERNS: ReadonlyArray<readonly [SelectionLocalAction, RegExp]> = [
  ['uppercase', /^(?:upper\s*case|all\s*caps|capitalize\s+all|caps)$/i],
  ['lowercase', /^(?:lower\s*case|all\s*lower\s*case|no\s*caps)$/i],
  ['title_case', /^(?:title\s*case|capitalize\s+(?:each\s+word|words))$/i],
  ['bullet_list', /^(?:bullet(?:ed)?\s*(?:list|points?)|bullets?|make\s+bullets?)$/i],
  ['remove_line_breaks', /^(?:remove\s+line\s*breaks?|one\s+line|single\s+line|join\s+lines?|unwrap(?:\s+lines?)?)$/i],
  [
    'trim_whitespace',
    /^(?:trim(?:\s+whitespace)?|clean\s+whitespace|strip\s+whitespace|fix\s+(?:spacing|whitespace))$/i
  ],
  ['quote', /^(?:a\s+)?(?:block\s*quote|quote(?:\s+this)?)$/i],
  ['code_block', /^(?:a\s+)?(?:fenced\s+)?(?:code\s*block|wrap\s+in\s+code|code)$/i]
]

export function parseSelectionCommand(spokenInstruction: string): ParsedSelectionCommand {
  const raw = spokenInstruction.trim().replace(TRAIL_PUNCT_RE, '').trim()
  const normalized = raw.replace(LEAD_FILLER_RE, '').replace(/\s+/g, ' ').trim()
  const candidate = normalized || raw

  for (const [action, pattern] of LOCAL_PATTERNS) {
    if (pattern.test(candidate) || pattern.test(raw)) {
      return { kind: 'local', action, normalizedInstruction: candidate.toLowerCase() }
    }
  }
  return { kind: 'semantic', instruction: raw }
}

const SMALL_TITLE_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'but',
  'by',
  'for',
  'in',
  'nor',
  'of',
  'on',
  'or',
  'per',
  'the',
  'to',
  'vs',
  'via'
])

function toTitleCase(input: string): string {
  const tokens = input.split(/(\s+)/)
  const wordIndices: number[] = []
  tokens.forEach((tok, idx) => {
    if (!/^\s+$/.test(tok) && tok.length > 0) wordIndices.push(idx)
  })
  const firstIdx = wordIndices[0] ?? -1
  const lastIdx = wordIndices[wordIndices.length - 1] ?? -1

  return tokens
    .map((tok, idx) => {
      if (/^\s+$/.test(tok) || tok.length === 0) return tok
      // Preserve all-caps acronyms (2+ letters like API, EUR, Q4)
      if (/^[A-Z0-9]{2,}$/.test(tok)) return tok
      const lower = tok.toLowerCase()
      if (idx !== firstIdx && idx !== lastIdx && SMALL_TITLE_WORDS.has(lower)) {
        return lower
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join('')
}

function toBulletList(input: string): string {
  const normalized = input.replace(/\r\n?/g, '\n').trim()
  let items = normalized
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length > 0)

  // Single-line comma/semicolon list fallback
  if (items.length === 1 && /[;,]/.test(items[0])) {
    const split = items[0]
      .split(/[;,]/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    if (split.length >= 2) items = split
  }

  return items.map((item) => `- ${item}`).join('\n')
}

function applyLocalAction(selection: string, action: SelectionLocalAction): string {
  switch (action) {
    case 'uppercase':
      return selection.toUpperCase()
    case 'lowercase':
      return selection.toLowerCase()
    case 'title_case':
      return toTitleCase(selection)
    case 'bullet_list':
      return toBulletList(selection)
    case 'remove_line_breaks':
      return selection
        .replace(/\r\n?/g, '\n')
        .replace(/\n+/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    case 'trim_whitespace':
      return selection
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    case 'quote':
      return selection
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => (line.trim().length > 0 ? `> ${line.replace(/^>\s*/, '')}` : '>'))
        .join('\n')
    case 'code_block': {
      const inner = selection.replace(/\r\n?/g, '\n').trim()
      if (inner.startsWith('```') && inner.endsWith('```')) return inner
      return `\`\`\`\n${inner}\n\`\`\``
    }
  }
}

const CHATTER_PREFIX_RE =
  /^(?:here(?:'s| is)\s+(?:the\s+)?(?:rewritten|transformed|updated|edited|revised|translated)\s+(?:text|version|output)\s*:\s*)/i

const URL_RE = /https?:\/\/[^\s<>)"']+/gi

const ALLOWS_LOSS_RE =
  /\b(?:short|shorter|concise|brief|summar|tldr|tl;dr|condense|trim|cut|drop|remove|delete|redac|anonymi|translate|tradui)/i

function buildSelectionLlmRequest(params: SelectionTransformParams, instruction: string): SelectionLlmRequest {
  const systemPrompt = [
    'You transform a user-selected text snippet according to a spoken instruction.',
    'Return ONLY the transformed text with no preamble, no explanation, and no surrounding quotes or code fences unless requested.',
    'Preserve every number, URL, currency amount, date, and proper name unless the instruction explicitly asks to change or omit them.',
    'Match the surrounding context seamlessly.'
  ].join(' ')

  const parts: string[] = [`Instruction: ${instruction}`]
  if (params.beforeContext?.trim()) parts.push(`Context before selection: ${params.beforeContext.slice(-160)}`)
  parts.push(`Selected text:\n${params.selection}`)
  if (params.afterContext?.trim()) parts.push(`Context after selection: ${params.afterContext.slice(0, 160)}`)

  return {
    systemPrompt,
    userPrompt: parts.join('\n\n'),
    selection: params.selection,
    instruction,
    beforeContext: params.beforeContext,
    afterContext: params.afterContext
  }
}

function sanitizeAndGuardSemanticOutput(
  original: string,
  instruction: string,
  rawOutput: string
): { ok: true; text: string } | { ok: false } {
  let out = rawOutput.trim()
  if (!out) return { ok: false }

  // Strip accidental LLM preamble chatter if present.
  out = out.replace(CHATTER_PREFIX_RE, '').trim()
  if (!out) return { ok: false }

  // Strip accidental surrounding markdown code fence unless user asked for code.
  if (!/\bcode\b/i.test(instruction) && /^```[\w-]*\n([\s\S]+?)\n```$/.test(out)) {
    out = out.replace(/^```[\w-]*\n([\s\S]+?)\n```$/, '$1').trim()
  }

  // Guard against runaway hallucination (> 5x original length + 400 chars).
  if (out.length > Math.max(original.length * 5, original.length + 400)) {
    return { ok: false }
  }

  // Preservation guard: URLs must never vanish or mutate unless explicitly instructed to remove/redact.
  if (!/\b(?:remove|strip|delete|redact|anonymi)\b/i.test(instruction)) {
    const urls = original.match(URL_RE) ?? []
    for (const url of urls) {
      if (!out.includes(url)) return { ok: false }
    }
  }

  // Preserve numeric values on non-lossy transforms (e.g. tone/formality edits).
  if (!ALLOWS_LOSS_RE.test(instruction)) {
    const numbers = original.match(/\b\d+(?:[.,]\d+)?\b/g) ?? []
    for (const num of numbers) {
      if (!out.includes(num)) return { ok: false }
    }
  }

  return { ok: true, text: out }
}

export async function transformSelectedText(params: SelectionTransformParams): Promise<SelectionTransformResult> {
  if (
    !params.selection ||
    params.selection.trim().length === 0 ||
    !params.instruction ||
    params.instruction.trim().length === 0
  ) {
    return { ok: false, reason: 'empty_input', text: params.selection ?? '', mode: 'none' }
  }

  const parsed = parseSelectionCommand(params.instruction)
  if (parsed.kind === 'local') {
    return {
      ok: true,
      text: applyLocalAction(params.selection, parsed.action),
      mode: 'local',
      action: parsed.action
    }
  }

  if (!params.llmTransform) {
    return { ok: false, reason: 'llm_unavailable', text: params.selection, mode: 'semantic' }
  }

  const req = buildSelectionLlmRequest(params, parsed.instruction)
  let raw: string
  try {
    raw = await params.llmTransform(req)
  } catch {
    return { ok: false, reason: 'llm_error', text: params.selection, mode: 'semantic' }
  }

  if (typeof raw !== 'string') {
    return { ok: false, reason: 'transform_rejected', text: params.selection, mode: 'semantic' }
  }

  const checked = sanitizeAndGuardSemanticOutput(params.selection, parsed.instruction, raw)
  if (!checked.ok) {
    return { ok: false, reason: 'transform_rejected', text: params.selection, mode: 'semantic' }
  }

  return { ok: true, text: checked.text, mode: 'semantic' }
}
