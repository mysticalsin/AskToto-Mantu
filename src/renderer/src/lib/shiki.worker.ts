// Highlighting runs here: compiling a grammar froze the window for half a second on a weak PC.
// Curated, fine-grained shiki: only the languages below ship, instead of the full ~200-grammar bundle
// that `codeToHtml` from 'shiki' pulls in (which code-split into wolfram/emacs-lisp/cpp megachunks).
import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import githubDark from 'shiki/themes/github-dark.mjs'

// Alias any incoming fence language → a loaded grammar, else 'text' (built-in, no grammar needed).
// Curated to the languages a meeting/sales/interview copilot actually shows. Rarer/heavier grammars
// (c/cpp/csharp/ruby/php/swift/kotlin/scala/toml) are dropped; they render as plain text, trimming the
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

/** One highlighter for the life of the worker; each grammar is its own chunk. */
const highlighter = createHighlighterCore({
  themes: [githubDark],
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

self.onmessage = async (event: MessageEvent<{ id: number; code: string; lang: string; theme: string }>) => {
  const { id, code, lang, theme } = event.data
  try {
    self.postMessage({ id, html: (await highlighter).codeToHtml(code, { lang: norm(lang), theme }) })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
