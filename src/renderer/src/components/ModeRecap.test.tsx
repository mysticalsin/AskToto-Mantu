import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { modeRecapSections, ModeRecapView } from './ModeRecap'
import { stripHiddenRecapSections, updateRecapTagsInMarkdown } from './recap-section-parser'

const render = (markdown: string, mode = 'meeting') =>
  renderToStaticMarkup(<ModeRecapView mode={mode} sections={modeRecapSections(markdown, mode)} />)

describe('MQA-325 mode lookup rendering', () => {
  it.each([
    '__proto__',
    'constructor',
    'toString'
  ])('renders inherited property mode %s with the custom-mode fallback', (mode) => {
    const html = render(
      '## Overview\nThe pilot launches Friday.\n## Action items\nDeliver the proposal by Tuesday — Alex.',
      mode
    )
    expect(html).toContain('Métis summary')
    expect(html).toContain('The pilot launches Friday.')
    expect(html).toContain('Deliver the proposal by Tuesday — Alex.')
  })

  it('keeps the normal built-in and custom summary labels', () => {
    expect(render('## Outcome\nReady.', 'meeting')).toContain('Meeting summary')
    expect(render('## Overview\nReady.', 'custom-review')).toContain('Métis summary')
  })
})

describe('MQA-324 lossless recap display', () => {
  it('preserves every useful nonempty section of an imported recap while hiding Notable quotes', () => {
    const kept = [
      'Title',
      'Tags',
      'Overview',
      'Topics',
      'Key Q&A',
      'Decisions',
      'Action items',
      'Next steps',
      'Open questions'
    ]
    const all = [...kept, 'Notable quotes']
    const html = render(all.map((heading, i) => `## ${heading}\nUNIQUE_CONTENT_${i}.`).join('\n'))
    for (let i = 0; i < kept.length; i++) expect(html).toContain(`UNIQUE_CONTENT_${i}.`)
    expect(html).not.toContain('Notable quotes')
    expect(html).not.toContain(`UNIQUE_CONTENT_${kept.length}.`)
  })

  it('renders inline heading content, including a final heading without a newline', () => {
    const text =
      '## Decisions: Launch Friday.\n## Action items: Send the proposal by Tuesday — Alex.\n## Open questions: Weekend coverage.'
    expect(modeRecapSections(text, 'meeting')).toEqual([
      { heading: 'Decisions', body: 'Launch Friday.' },
      { heading: 'Action items', body: 'Send the proposal by Tuesday — Alex.' },
      { heading: 'Open questions', body: 'Weekend coverage.' }
    ])
    const html = render(text)
    expect(html).toContain('Launch Friday.')
    expect(html).toContain('Send the proposal by Tuesday — Alex.')
    expect(html).toContain('Weekend coverage.')
  })

  it('renders translated full-width inline colons without changing body delimiters (MQA-329)', () => {
    const text =
      '## 概要： 合成の会議メモ。\n## 次の手順： 設定：保存: 続行。\n追記：確認する。\n## Open questions: Who covers the weekend?'
    expect(modeRecapSections(text, 'meeting')).toEqual([
      { heading: '概要', body: '合成の会議メモ。' },
      { heading: '次の手順', body: '設定：保存: 続行。\n追記：確認する。' },
      { heading: 'Open questions', body: 'Who covers the weekend?' }
    ])
    const html = render(text)
    expect(html).toContain('合成の会議メモ。')
    expect(html).toContain('設定：保存: 続行。')
    expect(html).toContain('追記：確認する。')
    expect(html).toContain('Who covers the weekend?')
  })

  it('keeps standard mode ordering and appends unrecognized nonempty sections in source order', () => {
    const html = render(
      '## Vendor note\nEXTRA_ONE\n## Open questions\nOPEN\n## Décisions\nEXTRA_TWO\n## Action items\nACTION\n## Outcome\nOUTCOME\n## Decisions\nDECISION'
    )
    const bodies = ['OUTCOME', 'DECISION', 'ACTION', 'OPEN', 'EXTRA_ONE', 'EXTRA_TWO']
    for (let i = 1; i < bodies.length; i++) expect(html.indexOf(bodies[i - 1])).toBeLessThan(html.indexOf(bodies[i]))
    for (const body of bodies) expect(html).toContain(body)
  })

  it('does not overwrite earlier bodies when a heading repeats', () => {
    const html = render(
      '## Action items\nFIRST_ACTION\n## Action items\nSECOND_ACTION\n## Appendix\nFIRST_APPENDIX\n## Appendix\nSECOND_APPENDIX'
    )
    for (const body of ['FIRST_ACTION', 'SECOND_ACTION', 'FIRST_APPENDIX', 'SECOND_APPENDIX'])
      expect(html).toContain(body)
  })

  it('retains prose before headings and custom inline text without silently dropping it', () => {
    const html = render(
      'Important caveat before the recap.\n\n## Decisions\nNone.\n## Custom note: Reviewer caveat.\nAdditional detail.'
    )
    expect(html).toContain('Important caveat before the recap.')
    expect(html).toContain('Reviewer caveat.')
    expect(html).toContain('Additional detail.')
  })

  it('preserves normal sales and unknown-mode recaps and escapes model-provided HTML', () => {
    const sales = render('## Next steps\nNEXT\n## Deal snapshot\nDEAL\n## Custom note\n<script>bad()</script>', 'sales')
    expect(sales.indexOf('DEAL')).toBeLessThan(sales.indexOf('NEXT'))
    expect(sales).toContain('&lt;script&gt;bad()&lt;/script&gt;')
    expect(sales).not.toContain('<script>')
    expect(render('## Overview\nCUSTOM_MODE_BODY', 'my-mode')).toContain('CUSTOM_MODE_BODY')
  })
})

describe('Structured Key Q&A and Action items cards', () => {
  it('renders pipe-formatted and legacy Key Q&A pairs as Q/A cards and highlights unresolved answers', () => {
    const md = [
      '## Key Q&A',
      '- Q: Can we launch the LATAM pilot before July? | A: Yes, 30 seats go live on June 15 at 18k EUR.',
      '- **What about SSO provisioning?** Unanswered, waiting on IT security sign-off.',
      '## Action items',
      '- Send the redlined MSA to legal | Owner: Sarah Chen | Due: Friday',
      '- Confirm 30 pilot user emails (Marc) by Tuesday',
      '- [x] Share the pricing deck | Owner: Tony'
    ].join('\n')
    const html = render(md, 'general')
    expect(html).toContain('data-recap-section="qa"')
    expect(html).toContain('data-qa-count="2"')
    expect(html).toContain('Can we launch the LATAM pilot before July?')
    expect(html).toContain('30 seats go live on June 15 at 18k EUR.')
    expect(html).toContain('data-qa-unresolved="true"')
    expect(html).toContain('Open')
    expect(html).toContain('data-recap-section="action"')
    expect(html).toContain('data-action-count="3"')
    expect(html).toContain('data-action-owner="Sarah Chen"')
    expect(html).toContain('data-action-due="Friday"')
    expect(html).toContain('data-action-owner="Marc"')
    expect(html).toContain('data-action-due="Tuesday"')
    expect(html).toContain('data-action-done="true"')
    expect(html).toContain('1/3 done')
    expect(html).not.toContain('**What about SSO provisioning?**')
  })

  it('supports French headings and multi-line Q/R pairs cleanly', () => {
    const md = [
      '## Questions-réponses clés',
      '- Q : Quel est le budget validé ?',
      '  R : 45 000 EUR HT validés pour le T3.',
      '## Actions à mener',
      '- Envoyer le contrat signé | Responsable : Camille | Échéance : Jeudi'
    ].join('\n')
    const html = render(md, 'general')
    expect(html).toContain('data-qa-count="1"')
    expect(html).toContain('Quel est le budget validé ?')
    expect(html).toContain('45 000 EUR HT validés pour le T3.')
    expect(html).toContain('data-action-owner="Camille"')
    expect(html).toContain('data-action-due="Jeudi"')
  })

  it('renders editable double-click hint and add/remove tag controls, and updates ## Tags markdown cleanly', () => {
    const md = '## Title: Q3 Pilot\n## Tags: Pilot, Pricing\n## Overview\nReady to launch.'
    const html = renderToStaticMarkup(
      <ModeRecapView
        mode="general"
        sections={modeRecapSections(md, 'general')}
        editable
        onDoubleClickEdit={() => undefined}
        onTagsChange={() => undefined}
      />
    )
    expect(html).toContain('data-recap-editable="true"')
    expect(html).toContain('Double-click to edit')
    expect(html).toContain('data-tag-remove="Pilot"')
    expect(html).toContain('data-tag-remove="Pricing"')
    expect(html).toContain('data-tag-add=""')

    const added = updateRecapTagsInMarkdown(md, ['Pilot', 'Pricing', 'Security'])
    expect(added).toContain('## Tags\nPilot, Pricing, Security')
    expect(added).toContain('## Overview\nReady to launch.')

    const removedAll = updateRecapTagsInMarkdown(md, [])
    expect(removedAll).not.toContain('## Tags')
    expect(removedAll).toContain('## Overview\nReady to launch.')

    const inserted = updateRecapTagsInMarkdown('## Overview\nOnly overview.', ['Urgent', 'Client'])
    expect(inserted).toBe('## Tags\nUrgent, Client\n\n## Overview\nOnly overview.')
  })

  it('strips Notable quotes and Citations marquantes from raw markdown while preserving other sections', () => {
    const md = [
      '## Key Q&A',
      '| Question | Answer |',
      '| --- | --- |',
      '| Launch date? | Friday |',
      '',
      '## Notable quotes',
      '> "Some noisy quote."',
      '',
      '## Action items',
      '- Ship the update',
      '',
      '## Citations marquantes',
      '> "Autre citation."'
    ].join('\n')
    const stripped = stripHiddenRecapSections(md)
    expect(stripped).toContain('## Key Q&A')
    expect(stripped).toContain('| Launch date? | Friday |')
    expect(stripped).toContain('## Action items')
    expect(stripped).not.toContain('Notable quotes')
    expect(stripped).not.toContain('Some noisy quote')
    expect(stripped).not.toContain('Citations marquantes')
    expect(stripped).not.toContain('Autre citation')
  })

  it('defines opaque Streamdown table tokens, dropdown popovers, and fullscreen expand modal backdrop', () => {
    const tokens = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')
    const base = readFileSync(new URL('../styles/base.css', import.meta.url), 'utf8')
    expect(tokens).toMatch(/--color-background:\s*#[0-9a-f]{6}/i)
    expect(tokens).toMatch(/--color-popover:\s*#[0-9a-f]{6}/i)
    expect(tokens).toContain('--color-border:')
    expect(base).toContain("[data-streamdown='table-fullscreen']")
    expect(base).toContain('z-index: 9999')
    expect(base).toContain('background: var(--color-popover)')
  })

  it('renders bold labels and nested bullet lists cleanly via Markdown inside section cards (no raw **)', () => {
    const md = [
      '## Deal snapshot',
      '**Account:** Copel, Mexico',
      '**Stage:** Existing account with **two thousand more devices**.',
      '',
      '## Buying signals',
      '- Copel was described as **very happy**.',
      '- Hybrid AI demand:',
      '  - Run on device.',
      '  - Reduce cloud token costs.'
    ].join('\n')
    const html = render(md, 'sales')
    expect(html).not.toContain('**Account:**')
    expect(html).not.toContain('**very happy**')
    expect(html).toContain('Account:')
    expect(html).toContain('Copel, Mexico')
    expect(html).toContain('Run on device.')
    expect(html).toContain('Reduce cloud token costs.')
  })
})
