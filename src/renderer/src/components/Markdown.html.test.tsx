/** HTML that a model writes into its answer: what formats the text stays, what could run does not. */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'

const render = (text: string): string => renderToStaticMarkup(<Markdown>{text}</Markdown>)

describe('HTML in an answer', () => {
  it('keeps line breaks, weight and keys, also inside a table', () => {
    expect(render('one<br>two <b>bold</b> <kbd>Ctrl</kbd>')).toContain('one<br/>two <b>bold</b> <kbd>Ctrl</kbd>')
    expect(render('| a | b |\n|---|---|\n| 1<br>2 | <b>x</b> |\n')).toMatch(/1<br\/>2.*<b>x<\/b>/s)
  })

  it.each([
    '<script>alert(1)</script>after',
    '<img src="x" onerror="alert(1)">after',
    '<iframe src="https://example.com"></iframe>after',
    '<a href="javascript:alert(1)">after</a>',
    '<a href="https://example.com" onclick="alert(1)">after</a>'
  ])('drops what could run from %s', (text) => {
    const html = render(text)
    expect(html).toContain('after')
    expect(html).not.toMatch(/<script|<iframe|onerror|onclick|javascript:/i)
  })
})
