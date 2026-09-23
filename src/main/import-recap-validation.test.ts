import { describe, expect, it } from 'vitest'
import { importedRecapProblem, localImportRecapProblem } from './import-recap-validation'

const headings = ['Title', 'Tags', 'Overview', 'Topics', 'Key Q&A', 'Decisions', 'Action items', 'Next steps', 'Open questions', 'Notable quotes']
const prefix = headings.map((heading) => `## ${heading}: Follow the specific instruction for ${heading}.`).join('\n')
const valid = headings.map((heading) => `## ${heading}\nContent for ${heading}.`).join('\n')
const complete = { status: 'complete', reason: 'stop' } as const
const check = (text = valid, completion: Parameters<typeof localImportRecapProblem>[1] = complete, transcript = 'A synthetic meeting transcript.') =>
  localImportRecapProblem(text, completion, prefix, transcript)

describe('MQA-327 local imported recap containment', () => {
  it('accepts complete structured notes without claiming their facts are verified', () => {
    expect(check()).toBeNull()
    expect(check(valid.replace('Content for Decisions.', 'None.').replace('Content for Action items.', 'None.'))).toBeNull()
  })

  it.each([undefined, { status: 'incomplete', reason: 'length' }, { status: 'complete', reason: 'unknown' }, { status: 'complete' }] as const)(
    'requires explicit successful local terminal metadata: %j', (completion) => {
      expect(localImportRecapProblem(valid, completion, prefix, 'Synthetic transcript')).toBe('invalid_completion')
    }
  )

  it('rejects the shape of the observed complete-but-unrelated unstructured response', () => {
    expect(check('A long but unrelated lesson about geometry. It does not summarize the supplied meeting.')).toBe('invalid_format')
  })

  it('rejects missing, empty and repeated sections instead of accepting incomplete structure', () => {
    expect(check(valid.replace('## Topics\nContent for Topics.\n', ''))).toBe('invalid_format')
    expect(check(valid.replace('Content for Topics.', '   '))).toBe('invalid_format')
    expect(check(valid.replace('## Topics', '## Overview'))).toBe('invalid_format')
  })

  it('preserves inline bodies, CRLF, preamble and extra distinct content', () => {
    const inline = headings.map((heading) => `## ${heading}: Body for ${heading}.`).join('\r\n')
    expect(check(`Here are the notes.\r\n${inline}\r\n## Appendix: An additional caveat.`)).toBeNull()
  })

  it('does not require English/French heading names for other selected summary languages', () => {
    const translated = ['Titel', 'Stichwörter', 'Überblick', 'Themen', 'Fragen und Antworten', 'Entscheidungen', 'Aufgaben', 'Nächste Schritte', 'Offene Fragen', 'Zitate']
    expect(check(translated.map((heading) => `## ${heading}: Ein synthetischer Inhalt.`).join('\n'))).toBeNull()
    expect(check(translated.map((heading) => `## ${heading}： Ein synthetischer Inhalt.`).join('\n'))).toBeNull()
  })

  it('does not count heading-shaped text inside backtick or tilde fences as actual sections', () => {
    for (const marker of ['```', '~~~']) expect(check(`${marker}markdown\n${valid}\n${marker}`)).toBe('invalid_format')
    expect(check(valid.replace('## Topics\nContent for Topics.', '```markdown\n## Topics\nContent for Topics.\n```'))).toBe('invalid_format')
  })

  it('does not treat empty fenced blocks as nonempty section content', () => {
    for (const marker of ['```', '~~~']) {
      expect(check(headings.map((heading) => `## ${heading}\n${marker}\n   \n${marker}`).join('\n'))).toBe('invalid_format')
      expect(check(headings.map((heading) => `## ${heading}\n${marker}\nA genuine code example.\n${marker}`).join('\n'))).toBeNull()
    }
  })

  it('does not treat an inline backtick code span as an opening fenced block', () => {
    expect(check(`\`\`\`synthetic title\`\`\`\n${valid}`)).toBeNull()
  })

  it('rejects copied prompt instructions absent from the actual transcript', () => {
    const echo = valid.replace('Content for Title.', 'Follow the specific instruction for Title.')
    expect(check(echo)).toBe('template_echo')
    expect(check(echo, complete, 'We discussed this literal wording: Follow the specific instruction for Title.')).toBeNull()
  })

  it('fails closed for an empty declared contract', () => {
    expect(localImportRecapProblem(valid, complete, '', 'Synthetic transcript')).toBe('invalid_format')
  })
})

describe('MQA-365 imported recap completion gate', () => {
  const speech = 'The project budget is three point five million USD. Send the checklist tomorrow.'
  const recap = [
    '## Title\nProject budget',
    '## Tags\nbudget, checklist, delivery',
    '## Overview\nThe budget is $3.5M, and the checklist is due tomorrow.',
    '## Topics\n- The team discussed the project budget and checklist.',
    '## Key Q&A\nThe checklist should be sent tomorrow.',
    '## Decisions\nThe budget remains at $3.5M.',
    '## Action items\n- Send the checklist tomorrow.',
    '## Next steps\n- Deliver the checklist tomorrow.',
    '## Open questions\nNone.',
    '## Notable quotes\n- "Send the checklist tomorrow."'
  ].join('\n')

  it('rejects a fabricated numeric amount even when the structure and stream completion look valid', () => {
    expect(importedRecapProblem(recap.replaceAll('$3.5M', '$8M'), prefix, speech)).toBe('unsupported_number')
  })

  it('rejects a fabricated explicit quote without using the generated recap as its own evidence', () => {
    expect(importedRecapProblem(recap.replace('"Send the checklist tomorrow."', '"Cancel the contract today."'), prefix, speech)).toBe('unsupported_quote')
  })

  it('rejects an empty section or template-only summary from any provider', () => {
    expect(importedRecapProblem(recap.replace('## Overview\nThe budget is $3.5M, and the checklist is due tomorrow.', '## Overview\n   '), prefix, speech)).toBe('invalid_format')
    const template = headings.map((heading) => `## ${heading}\nA synthetic note.`).join('\n')
    expect(importedRecapProblem(template, prefix, speech)).toBe('invalid_format')
  })

  it('does not mistake a diarization label for a numeric claim made in speech', () => {
    const labelled = recap.replace('The team discussed the project budget and checklist.', 'Speaker 1 discussed the project budget and checklist.')
    expect(importedRecapProblem(labelled, prefix, speech, ['Speaker 1'])).toBeNull()
  })

  it('keeps legitimate English-to-French numeric rendering and French verbatim speech', () => {
    const frenchSpeech = 'Le budget est de trois virgule cinq millions EUR. Envoyez le dossier demain.'
    const french = [
      '## Titre\nBudget du projet', '## Étiquettes\nbudget, dossier, livraison',
      '## Vue d’ensemble\nLe budget est de 3,5 M€, et le dossier doit être envoyé demain.',
      '## Sujets\n- Le budget et la livraison du dossier ont été discutés.',
      '## Questions et réponses\nLe dossier doit être envoyé demain.',
      '## Décisions\nLe budget reste de 3,5 M€.',
      '## Actions\n- Envoyer le dossier demain.', '## Prochaines étapes\n- Livrer le dossier demain.',
      '## Questions ouvertes\nAucune.', '## Citations\n- «Envoyez le dossier demain.»'
    ].join('\n')
    expect(importedRecapProblem(french, prefix, frenchSpeech)).toBeNull()
    expect(importedRecapProblem(recap, prefix, speech)).toBeNull()
  })

  it('accepts a currency symbol when speech used the currency word instead of an ISO code', () => {
    expect(importedRecapProblem(recap, prefix, speech.replace('million USD', 'million dollars'))).toBeNull()
  })

  it('accepts a verbatim quote split across adjacent ASR lines from the same identified speaker', () => {
    const splitSpeech = 'The project budget is three point five million USD.\nWe will send\nthe checklist tomorrow.'
    const splitRecap = recap.replace('"Send the checklist tomorrow."', '"We will send the checklist tomorrow."')
    expect(importedRecapProblem(splitRecap, prefix, splitSpeech, ['Speaker 1', 'Speaker 2', 'Speaker 2'])).toBeNull()
  })

  it('does not stitch words from different identified speakers into an invented quote', () => {
    const splitSpeech = 'The project budget is three point five million USD.\nWe will send\nthe checklist tomorrow.'
    const splitRecap = recap.replace('"Send the checklist tomorrow."', '"We will send the checklist tomorrow."')
    expect(importedRecapProblem(splitRecap, prefix, splitSpeech, ['Speaker 1', 'Speaker 2', 'Speaker 3'])).toBe('unsupported_quote')
  })

  it.each(['Approved.', 'Deal closed.', '“Approved merger'])(
    'MQA-365 rejects a fabricated notable quote without relying on balanced delimiters: %s', (line) => {
      expect(importedRecapProblem(recap.replace('"Send the checklist tomorrow."', line), prefix, speech)).toBe('unsupported_quote')
    }
  )

  it('does not mistake an unmatched quote mark on an absence word for a valid absence marker', () => {
    expect(importedRecapProblem(recap.replace('"Send the checklist tomorrow."', '“None'), prefix, speech)).toBe('unsupported_quote')
  })

  it('accepts a grounded quote with its known speaker attribution outside the quotation marks', () => {
    expect(importedRecapProblem(recap.replace('"Send the checklist tomorrow."', '"Send the checklist tomorrow." — Speaker 1'), prefix, speech, ['Speaker 1'])).toBeNull()
  })

  it('MQA-369 rejects an invented colon prefix even when the trailing word was spoken', () => {
    const attributed = recap.replace('"Send the checklist tomorrow."', 'The board approved: yes')
    expect(importedRecapProblem(attributed, prefix, `${speech}\nYes.`, ['Speaker 1', 'Speaker 2'])).toBe('unsupported_quote')
  })

  it('MQA-369 rejects a real quote assigned to a different identified speaker', () => {
    const attributed = recap.replace('"Send the checklist tomorrow."', 'Speaker 1: Approved.')
    const utterances = `${speech}\nApproved.`
    expect(importedRecapProblem(attributed, prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBe('unsupported_quote')
    expect(importedRecapProblem(attributed.replace('Speaker 1:', 'Speaker 2:'), prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBeNull()
  })

  it('MQA-369 binds quoted speaker bylines to the matching speech line', () => {
    const utterances = `${speech}\nApproved.`
    const wrong = recap.replace('"Send the checklist tomorrow."', '"Approved." — Speaker 1')
    expect(importedRecapProblem(wrong, prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBe('unsupported_quote')
    expect(importedRecapProblem(wrong.replace('Speaker 1', 'Speaker 2'), prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBeNull()
  })

  it('MQA-370 rejects wrongly attributed quotes outside Notable quotes', () => {
    const utterances = `${speech}\nApproved.`
    const suffix = recap.replace('The budget is $3.5M, and the checklist is due tomorrow.', '"Approved." — Speaker 1')
    const prefixClaim = recap.replace('The budget is $3.5M, and the checklist is due tomorrow.', 'Speaker 1: "Approved."')
    expect(importedRecapProblem(suffix, prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBe('unsupported_quote')
    expect(importedRecapProblem(prefixClaim, prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBe('unsupported_quote')
    expect(importedRecapProblem(suffix.replace('Speaker 1', 'Speaker 2'), prefix, utterances, ['Speaker 1', 'Speaker 2'])).toBeNull()
  })

  it('allows only explicit absence markers when the notable-quotes section has no speech quote', () => {
    expect(importedRecapProblem(recap.replace('- "Send the checklist tomorrow."', 'None.'), prefix, speech)).toBeNull()
    expect(importedRecapProblem(recap.replace('- "Send the checklist tomorrow."', 'Aucune.'), prefix, speech)).toBeNull()
  })

  it('does not let an extra heading move an unquoted quote outside the checked section', () => {
    const fabricated = recap.replace('- "Send the checklist tomorrow."', '- Approved.')
    expect(importedRecapProblem(fabricated.replace('## Notable quotes', '## Appendix\nOther information.\n## Notable quotes'), prefix, speech)).toBe('invalid_format')
  })

  it('does not let reordered headings move an unquoted quote outside the checked section', () => {
    const fabricated = recap.replace('- "Send the checklist tomorrow."', '- Approved.')
    expect(importedRecapProblem(fabricated.replace('## Open questions\nNone.\n## Notable quotes\n- Approved.', '## Notable quotes\n- Approved.\n## Open questions\nNone.'), prefix, speech)).toBe('invalid_format')
    expect(importedRecapProblem(fabricated.replace('## Open questions\nNone.\n## Notable quotes\n- Approved.', '## Local saying\n- Approved.\n## Open questions\nNone.'), prefix, speech)).toBe('invalid_format')
  })
})
