import { describe, expect, it } from 'vitest'
import { buildRecapEmail, followupMailFields } from './recap-email'

const META = { title: 'Weekly sync', date: '2026-12-16' }

const EN = [
  '## Summary',
  'We agreed to ship **Friday**, see [the plan](https://example.com/plan).',
  '',
  '## Key Q&A',
  '- Q: What is the SLA? | A: 99.9% uptime',
  '',
  '## Action items',
  '- Send the deck | Owner: Ana | Due: Friday',
  '- Book the room',
  '',
  '## Tags',
  '- pilot'
].join('\n')

const lines = (body: string): string[] => body.split('\r\n')

describe('buildRecapEmail', () => {
  it('005-US1-AS1: subject is Recap: <title> (<date>)', () => {
    expect(buildRecapEmail(EN, META).subject).toBe('Recap: Weekly sync (2026-12-16)')
  })

  it('005-US1-AS1: falls back sensibly when the title or the date is missing', () => {
    expect(buildRecapEmail(EN, { date: '2026-12-16' }).subject).toBe('Recap: Meeting (2026-12-16)')
    expect(buildRecapEmail(EN, { title: 'Weekly sync' }).subject).toBe('Recap: Weekly sync')
    expect(buildRecapEmail(EN).subject).toBe('Recap: Meeting')
    expect(buildRecapEmail(EN, { title: '  ', date: ' ' }).subject).toBe('Recap: Meeting')
  })

  it('005-US1-AS1: body starts with the title and date line, then the action items', () => {
    const out = lines(buildRecapEmail(EN, META).body)
    expect(out[0]).toBe('Weekly sync (2026-12-16)')
    expect(out[1]).toBe('')
    expect(out[2]).toBe('Action items')
    expect(out[3]).toBe('- Send the deck | Owner: Ana | Due: Friday')
    expect(out[4]).toBe('- Book the room')
  })

  it('005-FR-003: keeps the other sections in their original order after the actions', () => {
    const body = buildRecapEmail(EN, META).body
    const at = (text: string): number => body.indexOf(text)
    expect(at('Action items')).toBeLessThan(at('Summary'))
    expect(at('Summary')).toBeLessThan(at('Key Q&A'))
    expect(at('Key Q&A')).toBeLessThan(at('Tags'))
    expect(body.match(/Action items/g)).toHaveLength(1)
  })

  it('005-FR-003: without an action items section the recap keeps its order', () => {
    const md = '## Summary\nWe met.\n\n## Decisions\n- Ship it\n\n## Tags\n- pilot'
    const body = buildRecapEmail(md, META).body
    expect(body).toBe(
      ['Weekly sync (2026-12-16)', '', 'Summary', 'We met.', '', 'Decisions', '- Ship it', '', 'Tags', '- pilot'].join(
        '\r\n'
      )
    )
  })

  it('005-FR-003: keeps text before the first heading, ahead of the other sections', () => {
    const md = 'Quick note up front.\n\n## Action items\n- Call Sam\n\n## Summary\nDone.'
    const out = lines(buildRecapEmail(md, META).body)
    expect(out.indexOf('Action items')).toBeLessThan(out.indexOf('Quick note up front.'))
    expect(out.indexOf('Quick note up front.')).toBeLessThan(out.indexOf('Summary'))
  })

  it('005-FR-003: keeps the heading in the recap language and moves the French actions first', () => {
    const md = [
      '## Résumé',
      "L'équipe a validé le pilote à Montréal.",
      '',
      '## Questions-réponses clés',
      '- Q: Quel délai ? | A: Vendredi',
      '',
      '## Actions à mener',
      "- Préparer l'échéancier | Responsable: Zoé | Échéance: lundi",
      '',
      '## Étiquettes',
      '- pilote'
    ].join('\n')
    const body = buildRecapEmail(md, { title: 'Point hebdo', date: '16 déc. 2026' }).body
    const out = lines(body)
    expect(out[0]).toBe('Point hebdo (16 déc. 2026)')
    expect(out[2]).toBe('Actions à mener')
    expect(out[3]).toContain("Préparer l'échéancier")
    expect(body.indexOf('Actions à mener')).toBeLessThan(body.indexOf('Résumé'))
    expect(body.indexOf('Résumé')).toBeLessThan(body.indexOf('Questions-réponses clés'))
    expect(body).not.toContain('Action items')
  })

  it('005-FR-003: moves every action section first, in their own order', () => {
    const md = '## Summary\nA.\n\n## Next steps\n- one\n\n## Notes\nB.\n\n## Action items\n- two'
    const body = buildRecapEmail(md, META).body
    expect(body.indexOf('Next steps')).toBeLessThan(body.indexOf('Action items'))
    expect(body.indexOf('Action items')).toBeLessThan(body.indexOf('Summary'))
    expect(body.indexOf('Summary')).toBeLessThan(body.indexOf('Notes'))
  })

  it('005-FR-003: strips markdown into readable plain text and keeps "- " list items', () => {
    const md = [
      '# Big title',
      '### **Bold** heading',
      'Some *italic*, __bold__, `code` and ~~gone~~ text.',
      'A [link](https://example.com/a) and ![diagram](https://example.com/d.png).',
      '> quoted line',
      '* star bullet',
      '+ plus bullet',
      '  - nested bullet',
      '1. numbered',
      '---',
      '```',
      'fenced',
      '```'
    ].join('\n')
    const body = buildRecapEmail(md, META).body
    expect(body).not.toMatch(/[#*`~]/)
    expect(body).not.toMatch(/\]\(|!\[/)
    expect(body).not.toMatch(/^>/m)
    expect(body).toContain('Bold heading')
    expect(body).toContain('Some italic, bold, code and gone text.')
    expect(body).toContain('A link (https://example.com/a) and diagram.')
    expect(body).toContain('quoted line')
    expect(body).toContain('\r\n- star bullet')
    expect(body).toContain('\r\n- plus bullet')
    expect(body).toContain('\r\n  - nested bullet')
    expect(body).toContain('\r\n1. numbered')
    expect(body).toContain('fenced')
    expect(body).not.toContain('---')
  })

  it('005-FR-003: shows a link once when its text is the address', () => {
    const body = buildRecapEmail('## A\n[https://example.com](https://example.com) and <https://b.example>', META).body
    expect(body).toContain('https://example.com and https://b.example')
    expect(body).not.toContain('https://example.com (https://example.com)')
  })

  it('005-FR-003: keeps the subsections of an action section with it, first', () => {
    const md = '# Weekly\n## Summary\nA.\n## Action items\n### Ana\n- deck\n### Bob\n- room\n## Notes\nB.'
    const body = buildRecapEmail(md, META).body
    expect(body.indexOf('Action items')).toBeLessThan(body.indexOf('Ana'))
    expect(body.indexOf('Ana')).toBeLessThan(body.indexOf('Bob'))
    expect(body.indexOf('Bob')).toBeLessThan(body.indexOf('Summary'))
    expect(body.indexOf('Summary')).toBeLessThan(body.indexOf('Notes'))
  })

  it('005-FR-003: keeps a # that ends a word in a heading, drops a closing run', () => {
    const body = lines(buildRecapEmail('## Learn C#\nx\n## Tags ##\ny', {}).body)
    expect(body).toContain('Learn C#')
    expect(body).toContain('Tags')
  })

  it('005-FR-003: never reads underscores or stars inside a web address as emphasis', () => {
    const body = buildRecapEmail('See https://ex.com/_draft_/v1 and [doc](https://ex.com/a_b_c), *italic*.', {}).body
    expect(body).toBe('See https://ex.com/_draft_/v1 and doc (https://ex.com/a_b_c), italic.')
  })

  it('005-FR-003: keeps fenced lines as written and still orders the actions after an unclosed fence', () => {
    const fenced = buildRecapEmail('## Notes\n```\n# not a heading\n- raw *x*\n```', {}).body
    expect(lines(fenced)).toEqual(['Notes', '# not a heading', '- raw *x*'])
    const stray = buildRecapEmail('## Notes\n```\nstray\n## Action items\n- a', {}).body
    expect(lines(stray)).toEqual(['Action items', '- a', '', 'Notes', 'stray'])
  })

  it('005-FR-003: does not eat underscores inside words', () => {
    const body = buildRecapEmail('## A\nUse snake_case_name and file_v2_final.', META).body
    expect(body).toContain('snake_case_name and file_v2_final.')
  })

  it('005-FR-003: turns a pipe table into rows without the separator line', () => {
    const md = '## Action items\n| Task | Owner |\n| --- | --- |\n| Send deck | Ana |'
    const body = buildRecapEmail(md, META).body
    expect(body).toContain('Task | Owner\r\nSend deck | Ana')
    expect(body).not.toContain('---')
  })

  it('005-FR-003: drops the hidden Notable quotes section like the screen does', () => {
    const md = '## Summary\nHi.\n\n## Notable quotes\n- "secret"\n\n## Tags\n- a'
    const body = buildRecapEmail(md, META).body
    expect(body).not.toContain('Notable quotes')
    expect(body).not.toContain('secret')
  })

  it('005-US2-AS4: the whole body uses CRLF and no bare LF', () => {
    const body = buildRecapEmail(EN, META).body
    expect(body).toContain('\r\n')
    expect(body).not.toMatch(/(?<!\r)\n/)
  })

  it('005-US1-AS4: reflects edited text exactly as given', () => {
    const edited = EN.replace('Book the room', 'Book the big room (edited)')
    expect(buildRecapEmail(edited, META).body).toContain('- Book the big room (edited)')
  })

  it('005-FR-003: collapses runs of blank lines and trims the ends', () => {
    const body = buildRecapEmail('\n\n## A\n\n\n\nText\n\n\n', META).body
    expect(body).not.toMatch(/(\r\n){3,}/)
    expect(body.endsWith('Text')).toBe(true)
  })

  it('a heading followed by a long run of blanks does not hold the window up', () => {
    const start = performance.now()
    const blanks = ' '.repeat(4000)
    expect(buildRecapEmail(`##${blanks}\u2028Risks`, META).body).toContain('##')
    expect(buildRecapEmail(`##${blanks}Risks${blanks}##${blanks}\n- One`, META).body).toBe(
      buildRecapEmail('## Risks\n- One', META).body
    )
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('005-FR-002: an empty recap still yields a usable subject and a header-only body', () => {
    const out = buildRecapEmail('', META)
    expect(out.subject).toBe('Recap: Weekly sync (2026-12-16)')
    expect(out.body).toBe('Weekly sync (2026-12-16)')
  })
})

describe('followupMailFields', () => {
  it.each([
    ['Subject: Next steps\n\nHello,', 'Next steps'],
    ['\n**Subject:** Next steps\nHello,', 'Next steps'],
    ['Objet\u00a0: Prochaines étapes\n\nHello,', 'Prochaines étapes'],
    ['Assunto: Próximos passos\r\n\r\nHello,', 'Próximos passos'],
    ['Temat: Dalsze kroki\n\nHello,', 'Dalsze kroki'],
    ['Тема: Следующие шаги\n\nHello,', 'Следующие шаги'],
    ['제목: 다음 단계\n\nHello,', '다음 단계'],
    ['الموضوع: الخطوات التالية\n\nHello,', 'الخطوات التالية'],
    ['Ämne: Nästa steg\n\nHello,', 'Nästa steg'],
    ['Emne: Neste steg\n\nHello,', 'Neste steg'],
    ['Konu: Sonraki adımlar\n\nHello,', 'Sonraki adımlar'],
    ['Subjek: Langkah berikutnya\n\nHello,', 'Langkah berikutnya'],
    ['主題：下一步\n\nHello,', '下一步']
  ])('reads the subject line of %j', (text, subject) => {
    expect(followupMailFields(text, 'Follow-up')).toEqual({ subject, body: 'Hello,' })
  })

  it.each(['Hello,\n\nSubject: the pilot.', 'Subject:\nHello,', ''])('keeps %j whole', (text) => {
    expect(followupMailFields(text, 'Follow-up')).toEqual({ subject: 'Follow-up', body: text })
  })
})
