import { describe, expect, it } from 'vitest'
import { parseRecapMarkdown, recapMarkdownToHtml } from './transcripts-recap'

describe('recapMarkdownToHtml (PDF export)', () => {
  it('renders numbered lists, ### headings, nested bullets and bold, escaping the text first', () => {
    const html = recapMarkdownToHtml(
      '### Owners\n1. Send the **revised** quote\n2. Book <b>venue</b>\n- parent\n  - child\n\n**Note:** done'
    )
    expect(html).toContain('<h3>Owners</h3>')
    expect(html).toContain('<ol><li>Send the <strong>revised</strong> quote</li>')
    expect(html).toContain('<li>Book &lt;b&gt;venue&lt;/b&gt;</li></ol>')
    expect(html).toContain('<ul><li>parent<ul><li>child</li></ul></li></ul>')
    expect(html).toContain('<p><strong>Note:</strong> done</p>')
    expect(html).not.toContain('<b>')
    expect(html).not.toContain('**')
  })

  it('keeps the original shape: ## headings, flat bullets, paragraphs', () => {
    const html = recapMarkdownToHtml('## Overview\n- one\n* two\n\nplain line')
    expect(html).toContain('<h2>Overview</h2>')
    expect(html).toContain('<ul><li>one</li>')
    expect(html).toContain('<li>two</li></ul>')
    expect(html).toContain('<p>plain line</p>')
  })

  it('leaves an unmatched ** alone and never emits markup from the model text', () => {
    const html = recapMarkdownToHtml('1. a ** b\n2. <script>alert(1)</script>')
    expect(html).toContain('<li>a ** b</li>')
    expect(html).not.toContain('<script>alert')
  })

  it('handles CRLF input', () => {
    const html = recapMarkdownToHtml('1. one\r\n2. two\r\n')
    expect(html).toContain('<ol><li>one</li><li>two</li></ol>')
  })
})

describe('an empty section is not a task, and a printed recap is named', () => {
  it('lists no action item for a sentence saying there is none', () => {
    for (const none of [
      'None.',
      'None stated in the transcript.',
      'No action items were identified.',
      'Aucune action mentionnée dans la réunion.'
    ]) {
      expect(parseRecapMarkdown(`## Action items\n- ${none}`).actionItems).toEqual([])
    }
    expect(parseRecapMarkdown('## Action items\n- None of the vendors replied, chase them').actionItems).toHaveLength(1)
  })

  it('gives the page a title, so the PDF is not named after its address', () => {
    expect(recapMarkdownToHtml('## Recap', 'Pilot <review>')).toContain('<title>Pilot &lt;review&gt;</title>')
    expect(recapMarkdownToHtml('## Recap')).toContain('<title>Meeting recap</title>')
  })
})
