/**
 * answer-markdown.ts: makes a model's raw answer safe to hand to the markdown renderer.
 *
 * Small models fold a code fence onto the line around it ("Here: ```python ...", a closing fence glued to the last
 * code line, a whole fence on one line). A renderer then sees a paragraph plus an empty block. normalizeFences puts
 * every fence on its own lines; latexToPlain turns LaTeX math into readable text (no math renderer ships, so raw
 * `$\propto 1/\lambda^4$` was shown as typed). Both skip fenced code, work on a half-streamed answer and are
 * idempotent. Pure: no I/O.
 */

const FENCE_LANGS = new Set(['python', 'py', 'js', 'javascript', 'ts', 'typescript', 'tsx', 'jsx', 'bash', 'sh', 'shell', 'zsh', 'json', 'sql', 'go', 'rust', 'java', 'c', 'cpp', 'csharp', 'html', 'css', 'yaml', 'yml', 'ruby', 'php', 'swift', 'kotlin', 'text'])

/** CRLF to LF, then every fence opener and closer on its own line, and a one-line "```lang code```" opened out. */
export function normalizeFences(markdown: string): string {
  let text = markdown.replace(/\r\n?/g, '\n')
  if (!text.includes('```')) return text
  // One-line block: ```python def f(): return 1``` (no newline between the fences).
  text = text.replace(/```([^\n`]+?)```/g, (_m, inner: string) => {
    const first = /^([A-Za-z0-9_+-]+)[ \t]+(.+)$/.exec(inner.trim())
    const known = first && FENCE_LANGS.has(first[1].toLowerCase())
    return `\n\`\`\`${known ? first[1] : ''}\n${known ? first[2] : inner.trim()}\n\`\`\`\n`
  })
  const out: string[] = []
  let open = false
  for (const line of text.split('\n')) {
    const parts = line.split('```')
    if (parts.length === 1) {
      out.push(line)
      continue
    }
    // Walk the fence markers on this line, splitting text before an opener / after a closer onto their own lines.
    parts.forEach((part, i) => {
      if (i === 0) {
        if (part.trim()) out.push(part)
        return
      }
      if (!open) {
        // `part` is the info string and any code that followed the opener on the same line.
        const m = /^([A-Za-z0-9_+-]*)(?:[ \t]+(.*))?$/.exec(part)
        out.push('```' + (m ? m[1] : ''))
        if (m?.[2]) out.push(m[2])
        open = true
      } else {
        out.push('```')
        if (part.trim()) out.push(part)
        open = false
      }
    })
  }
  return out.join('\n')
}

const GREEK: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', pi: 'π',
  rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω',
  Gamma: 'Γ', Lambda: 'Λ', Phi: 'Φ', Pi: 'Π', Theta: 'Θ'
}
const SYMBOL: Record<string, string> = {
  propto: '∝', times: '×', cdot: '·', approx: '≈', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', pm: '±',
  infty: '∞', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', in: '∈', sum: 'Σ', int: '∫', partial: '∂',
  nabla: '∇', ldots: '...', dots: '...', cdots: '...', degree: '°', circ: '°', sim: '~'
}
const SUP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻', '+': '⁺' }
const SUB: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' }

const mapAll = (s: string, table: Record<string, string>): string | null => {
  let out = ''
  for (const ch of s) {
    if (!table[ch]) return null
    out += table[ch]
  }
  return out
}

/** One LaTeX expression as plain readable text. */
export function latexToPlain(expr: string): string {
  let s = expr
  for (let i = 0; i < 4; i++) {
    s = s
      .replace(/\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_m, a: string, b: string) => `(${a})/(${b})`)
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
      .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\s*\{([^{}]*)\}/g, '$1')
  }
  s = s
    .replace(/\\(?:left|right|big|Big)\b/g, '')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\([A-Za-z]+)/g, (_m, name: string) => GREEK[name] ?? SYMBOL[name] ?? name)
    .replace(/\^\{([^{}]*)\}|\^([A-Za-z0-9+-])/g, (_m, a: string | undefined, b: string | undefined) => {
      const t = a ?? b ?? ''
      return mapAll(t, SUP) ?? `^(${t})`
    })
    .replace(/_\{([^{}]*)\}|_([A-Za-z0-9])/g, (_m, a: string | undefined, b: string | undefined) => {
      const t = a ?? b ?? ''
      return mapAll(t, SUB) ?? `_${t}`
    })
    .replace(/[{}]/g, '')
  return s.replace(/\s+/g, ' ').trim()
}

// An expression is math, not a price, when it carries a LaTeX command or a ^ / _ script.
const LOOKS_LIKE_MATH = /\\[A-Za-z]|[\^_]/

function convertMath(segment: string): string {
  return segment
    .replace(/\$\$([^$]+?)\$\$/g, (m, e: string) => (LOOKS_LIKE_MATH.test(e) ? latexToPlain(e) : m))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, e: string) => latexToPlain(e))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, e: string) => latexToPlain(e))
    .replace(/(?<![\\$\w])\$(?=\S)([^$\n]+?)(?<=\S)\$(?!\d)/g, (m, e: string) => (LOOKS_LIKE_MATH.test(e) ? latexToPlain(e) : m))
}

/** LaTeX math outside code fences and inline code, as readable text. */
export function mathToPlainText(markdown: string): string {
  if (!/[$\\]/.test(markdown)) return markdown
  const pieces = markdown.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
  return pieces.map((piece, i) => (i % 2 === 1 ? piece : convertMath(piece))).join('')
}

/** Everything the renderer needs done to a raw answer. */
export function prepareAnswerMarkdown(raw: string): string {
  return mathToPlainText(normalizeFences(raw))
}
