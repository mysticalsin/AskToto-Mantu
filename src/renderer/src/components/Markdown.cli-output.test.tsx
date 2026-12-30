/**
 * Answers captured from the real Claude Code CLI in QA round 5, rendered the way the Ask card renders them.
 * The table came back as pipes and renders as a real <table>; the code fence without a language used to leave a
 * stray "CODE" label in the card (and in any copy of its text).
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CodeBlock } from './CodeBlock'
import { Markdown } from './Markdown'

const TABLE = '| Fruit | Color |\n|---|---|\n| Apple | Red |\n| Banana | Yellow |\n| Grape | Purple |'
const LIST = '- Confirm the decision-maker.\n- Send the agenda a day ahead.\n- Review open items.'

describe('CLI answers render as markdown', () => {
  it('lets a paragraph take its direction from its own text', () => {
    expect(renderToStaticMarkup(<Markdown>{'שלום, זה משפט בעברית!'}</Markdown>)).toMatch(
      /<p[^>]*dir="rtl"|dir="rtl"[^>]*><p/
    )
    expect(renderToStaticMarkup(<Markdown>{'A sentence in English!'}</Markdown>)).not.toContain('dir="rtl"')
  })

  it('a pipe table becomes a real table with a header row', () => {
    const html = renderToStaticMarkup(<Markdown>{TABLE}</Markdown>)
    expect(html).toContain('<table')
    expect(html).toMatch(/<th[^>]*>\s*Fruit/)
    expect(html).toMatch(/<td[^>]*>\s*Banana/)
    expect(html).not.toContain('|---|')
  })

  it('a dash list becomes list items', () => {
    const html = renderToStaticMarkup(<Markdown>{LIST}</Markdown>)
    expect(html.match(/<li/g)).toHaveLength(3)
  })

  it('a fenced block keeps its language label and its code', () => {
    const html = renderToStaticMarkup(
      <CodeBlock data-block className="language-python">
        {'def reverse_string(s: str) -> str:\n    return s[::-1]\n'}
      </CodeBlock>
    )
    expect(html).toContain('>python<')
    expect(html).toContain('reverse_string')
  })

  it('a fence with no language shows no stray "code" label', () => {
    const html = renderToStaticMarkup(<CodeBlock data-block>{'ls -la\n'}</CodeBlock>)
    expect(html).not.toMatch(/>\s*code\s*</i)
    expect(html).toContain('ls -la')
  })

  it('R6: a fence folded onto its neighbours still renders as a block holding the code, not a prose line', () => {
    for (const raw of [
      '```python\r\ndef reverse_string(s: str) -> str:\r\n    return s[::-1]\r\n```',
      '```python def reverse_string(s: str) -> str: return s[::-1]```',
      'Here:```python\ndef reverse_string(s: str) -> str:\n    return s[::-1]```'
    ]) {
      const html = renderToStaticMarkup(<Markdown>{raw}</Markdown>)
      expect(html, raw).toMatch(/<pre[^>]*>[\s\S]*reverse_string[\s\S]*<\/pre>|data-block|Copy/)
      expect(html, raw).not.toContain('```')
    }
  })

  it('R6: LaTeX math reads as plain text', () => {
    const html = renderToStaticMarkup(<Markdown>{'Rayleigh scattering is $\\propto 1/\\lambda^4$.'}</Markdown>)
    expect(html).toContain('∝ 1/λ⁴')
    expect(html).not.toContain('\\propto')
  })
})
