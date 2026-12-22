import { useEffect, useRef, useState } from 'react'
// Curated, fine-grained shiki: only the languages below ship, instead of the full ~200-grammar bundle
// that `codeToHtml` from 'shiki' pulls in (which code-split into wolfram/emacs-lisp/cpp megachunks).
import { createHighlighterCore, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import githubDark from 'shiki/themes/github-dark.mjs'
import { Copy, Check, WrapText } from 'lucide-react'
import { sanitizeShikiHtml } from '@shared/sanitize-html'
import { useIsCodeFenceIncomplete } from 'streamdown'

// Alias any incoming fence language → a loaded grammar, else 'text' (built-in, no grammar needed).
// Curated to the languages a meeting/sales/interview copilot actually shows. Rarer/heavier grammars
// (c/cpp/csharp/ruby/php/swift/kotlin/scala/toml) are dropped — they render as plain text, trimming the
// shipped grammar chunks (incl. the ~637KB cpp chunk).
const ALIAS: Record<string, string> = {
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  javascript: 'javascript',
  jsx: 'jsx',
  json: 'json',
  python: 'python',
  py: 'python',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  zsh: 'bash',
  html: 'html',
  xml: 'html',
  css: 'css',
  go: 'go',
  golang: 'go',
  rust: 'rust',
  rs: 'rust',
  java: 'java',
  sql: 'sql',
  yaml: 'yaml',
  yml: 'yaml',
  markdown: 'markdown',
  md: 'markdown',
  diff: 'diff',
  patch: 'diff'
}
const norm = (l: string): string => ALIAS[(l || '').toLowerCase()] || 'text'

let hlPromise: Promise<HighlighterCore> | null = null
/** Singleton highlighter — created once with the curated grammar set, reused for every block. */
function highlighter(): Promise<HighlighterCore> {
  if (!hlPromise) {
    hlPromise = createHighlighterCore({
      themes: [githubDark],
      // Lazy: each grammar is its own chunk, fetched only when the first code block actually renders,
      // keeping ~2MB of TextMate grammars out of the cold-start bundle of an otherwise-idle overlay.
      langs: [
        import('shiki/langs/typescript.mjs'),
        import('shiki/langs/tsx.mjs'),
        import('shiki/langs/javascript.mjs'),
        import('shiki/langs/jsx.mjs'),
        import('shiki/langs/json.mjs'),
        import('shiki/langs/python.mjs'),
        import('shiki/langs/bash.mjs'),
        import('shiki/langs/html.mjs'),
        import('shiki/langs/css.mjs'),
        import('shiki/langs/go.mjs'),
        import('shiki/langs/rust.mjs'),
        import('shiki/langs/java.mjs'),
        import('shiki/langs/sql.mjs'),
        import('shiki/langs/yaml.mjs'),
        import('shiki/langs/markdown.mjs'),
        import('shiki/langs/diff.mjs')
      ],
      engine: createJavaScriptRegexEngine({ forgiving: true })
    })
  }
  return hlPromise
}

/** MQA-270 (B3): the warm is exported for Markdown.tsx to fire ON MOUNT, no longer a module-scope side
 *  effect. As a bare side effect it ran the moment this module loaded — and once B2's static-import
 *  chain existed, that was BOOT, pulling 622 kB of oniguruma wasm plus 1.11 MB of grammars into every
 *  launch and pinning the HighlighterCore forever via the hlPromise singleton, for a surface most
 *  sessions never render. Firing on Markdown mount keeps the original intent (the first code block must
 *  not burst-fetch grammars mid-answer) while a session that never renders markdown never pays it. */
export function warmHighlighter(): void {
  if (typeof window === 'undefined') return
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
  const warm = (): void => void highlighter().catch(() => {})
  if (ric) ric(warm)
  else setTimeout(warm, 2000)
}

/** The text a highlighted blob would show: tags dropped, the few entities shiki emits decoded. */
export function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x?[0-9a-f]+;/gi, 'x')
    .replace(/&amp;/g, '&')
}

/**
 * Highlighted, sanitized html for a block, or '' when it cannot be trusted to show the code: the highlighter threw,
 * the sanitizer emptied it, or what remains is not the code (an empty shiki pre was painted as a blank block while
 * the code sat in the prose). The caller then shows the plain code instead, so a block is never empty.
 */
export function safeHighlight(highlight: () => string, code: string): string {
  try {
    const html = sanitizeShikiHtml(highlight())
    const squash = (t: string): string => t.replace(/\s+/g, '')
    return html && squash(visibleText(html)) === squash(code) ? html : ''
  } catch {
    return ''
  }
}

/** Block code with real shiki colors (inline-styled spans → always render). */
function Block({ code, lang }: { code: string; lang: string }): JSX.Element {
  // The html is stored with the code it was made from, so it is never shown for newer code.
  const [done, setDone] = useState({ code: '', lang: '', html: '' })
  const html = done.code === code && done.lang === lang ? done.html : ''
  const open = useIsCodeFenceIncomplete()
  const [copied, setCopied] = useState(false)
  const [wrap, setWrap] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    // Highlight when the block closes: redoing a growing block on each update is O(n^2). The long wait covers
    // an answer stopped before its closing fence.
    const t = setTimeout(
      () => {
        const settle = (html: string): void => {
          if (alive) setDone({ code, lang, html })
        }
        highlighter()
          .then((h) =>
            settle(safeHighlight(() => h.codeToHtml(code, { lang: norm(lang), theme: 'github-dark' }), code))
          )
          .catch(() => settle(''))
      },
      open ? 1000 : 90
    )
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [code, lang, open])

  const copy = (): void => {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      })
      .catch(() => {})
  }

  return (
    <div className="group relative my-2 overflow-hidden rounded-xl border border-[var(--color-hair-soft)]">
      <div className="flex items-center justify-between border-b border-[var(--color-hair-soft)] bg-white/[0.05] px-3 py-1.5">
        <span className="min-w-0 truncate font-ui text-[11px] uppercase tracking-wide text-[color:var(--color-ink-2)]">
          {lang}
        </span>
        <button
          type="button"
          onClick={() => setWrap((w) => !w)}
          aria-pressed={wrap}
          title="Wrap long lines"
          className={[
            'no-drag focus-ring ml-auto mr-1 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-white/10',
            wrap ? 'text-[color:var(--color-ink)]' : 'text-[color:var(--color-ink-2)]'
          ].join(' ')}
        >
          <WrapText size={11} />
          Wrap
        </button>
        <button
          type="button"
          onClick={copy}
          className={[
            'no-drag focus-ring flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-white/10',
            copied
              ? 'text-[var(--color-success)]'
              : 'text-[color:var(--color-ink-2)] hover:text-[color:var(--color-ink)]'
          ].join(' ')}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {html ? (
        <div
          ref={ref}
          className={`sd-shiki max-h-[min(46vh,420px)] overflow-auto p-3 text-[13px] leading-relaxed [&_pre]:!bg-transparent ${wrap ? '[&_pre]:whitespace-pre-wrap [&_pre]:break-words' : ''}`}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre
          className={`max-h-[min(46vh,420px)] overflow-auto p-3 text-[13px] leading-relaxed text-[color:var(--color-ink)] ${wrap ? 'whitespace-pre-wrap break-words' : ''}`}
        >
          <code>{code}</code>
        </pre>
      )}
    </div>
  )
}

/**
 * Authoritative fenced-vs-inline signal. Streamdown never passes an `inline` boolean prop to `code` —
 * it distinguishes the two by whether the rendering `pre` wrapper stamped a `data-block` prop onto the
 * code element (see Markdown.tsx's `pre` override). A genuinely fenced ``` block must always render as
 * a block regardless of line count or language; only a real single-backtick inline `code` (no enclosing
 * `pre`, so no `data-block`) gets the pill.
 */
export function isFencedBlock(props: Record<string, unknown>): boolean {
  return 'data-block' in props
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Drop-in for streamdown/markdown `code`: block → shiki, inline → pill. */
export function CodeBlock(props: any): JSX.Element {
  const { className, children } = props
  const text = String(children ?? '').replace(/\n$/, '')
  const lang = /language-(\w+)/.exec(className || '')?.[1] || ''
  if (!isFencedBlock(props)) {
    return (
      <code className="rounded-[5px] bg-white/[0.09] px-[0.36em] py-[0.1em] text-[0.9em] break-words">{children}</code>
    )
  }
  return <Block code={text} lang={lang} />
}
