import { describe, it, expect } from 'vitest'
import { isFencedBlock, safeHighlight, visibleText } from './CodeBlock'

// Regression test: a single-line fenced ``` block with no language used to render as an inline pill
// because the old heuristic (`lang !== '' || text.includes('\n')`) has no way to tell a bare one-line
// fence from genuine inline code — both have no language and no embedded newline. Streamdown itself
// never passes an `inline` prop; the only reliable signal is whether the `pre` wrapper stamped
// `data-block` onto the code element (see Markdown.tsx). isFencedBlock must gate on that alone.
describe('isFencedBlock — fenced-vs-inline code signal', () => {
  it('treats a code element carrying data-block as a fenced block, regardless of its value', () => {
    expect(isFencedBlock({ 'data-block': true })).toBe(true)
    expect(isFencedBlock({ 'data-block': 'true' })).toBe(true)
    expect(isFencedBlock({ 'data-block': false })).toBe(true) // key PRESENCE is the signal, not truthiness
  })

  it('treats a code element with no data-block key as genuinely inline', () => {
    expect(isFencedBlock({})).toBe(false)
    expect(isFencedBlock({ className: undefined, children: 'ls -la' })).toBe(false)
  })

  it('is unaffected by language or newline content — those no longer decide block-vs-inline', () => {
    // A single-line, no-language fence (the regressed case): still a block once tagged.
    expect(isFencedBlock({ 'data-block': true, className: '', children: 'ls -la' })).toBe(true)
    // Multi-line or language-tagged content with NO data-block (shouldn't normally happen, but the
    // helper must not fall back to guessing from content) is still classified as inline.
    expect(isFencedBlock({ className: 'language-bash', children: 'ls -la\npwd' })).toBe(false)
  })
})

// R6: a code answer drew an empty block (a shiki pre with no text) with the code flattened into the prose above it.
describe('safeHighlight never yields an empty block', () => {
  const code = 'def f(s):\n    return s[::-1]'
  it('keeps highlighted html that carries the code', () => {
    const html = '<pre class="shiki"><code><span class="line"><span style="color:#f97583">def</span><span> f(s):</span></span>\n<span class="line"><span>    return s[::-1]</span></span></code></pre>'
    expect(safeHighlight(() => html, code)).toBe(html)
  })
  it('falls back to plain code for an html shell with no text, a throw, or different text', () => {
    expect(safeHighlight(() => '<pre class="shiki"><code></code></pre>', code)).toBe('')
    expect(safeHighlight(() => { throw new Error('no grammar') }, code)).toBe('')
    expect(safeHighlight(() => '<pre><code><span>other</span></code></pre>', code)).toBe('')
    expect(safeHighlight(() => '<script>x</script>', code)).toBe('')
  })
  it('reads entities back to the code text', () => {
    expect(visibleText('<span>a &lt; b &amp;&amp; c</span>')).toBe('a < b && c')
  })
})
