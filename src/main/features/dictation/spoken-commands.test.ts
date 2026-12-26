import { describe, expect, it } from 'vitest'
import { applySpokenCommands } from './spoken-commands'

describe('spoken-commands (V1)', () => {
  it('converts paragraph, line, and bullet commands into structural breaks', () => {
    expect(applySpokenCommands('First paragraph. New paragraph Second paragraph.')).toBe(
      'First paragraph.\n\nSecond paragraph.'
    )
    expect(applySpokenCommands('Intro, next paragraph body')).toBe('Intro\n\nbody')
    expect(applySpokenCommands('First item, new line Second item')).toBe('First item\nSecond item')
    expect(applySpokenCommands('First item next line, Second item')).toBe('First item\nSecond item')
    expect(applySpokenCommands('First item. Newline. Second item')).toBe('First item.\nSecond item')
    expect(applySpokenCommands('Items: new bullet point apples, next bullet point pears')).toBe(
      'Items:\n- apples\n- pears'
    )
    expect(applySpokenCommands('Tasks: bullet point call team, new bullet send deck')).toBe(
      'Tasks:\n- call team\n- send deck'
    )
  })

  it('guards prose preceded by all 34 determiners and modifiers', () => {
    const determiners = [
      'a',
      'an',
      'the',
      'this',
      'that',
      'these',
      'those',
      'each',
      'every',
      'any',
      'some',
      'no',
      'one',
      'single',
      'my',
      'your',
      'his',
      'her',
      'its',
      'our',
      'their',
      'whole',
      'entire',
      'another',
      'first',
      'second',
      'third',
      'last',
      'final',
      'previous',
      'extra',
      'per',
      'blank',
      'empty'
    ]
    expect(determiners).toHaveLength(34)

    for (const det of determiners) {
      const sentence = `Keep ${det} new line here`
      expect(applySpokenCommands(sentence), det).toBe(sentence)
    }

    expect(applySpokenCommands('Add a bullet point system')).toBe('Add a bullet point system')
    expect(applySpokenCommands('Check our new line of products')).toBe('Check our new line of products')
    expect(applySpokenCommands('Launch new line of products today')).toBe('Launch new line of products today')
    expect(applySpokenCommands('Read every new paragraph carefully')).toBe('Read every new paragraph carefully')
  })

  it('still converts commands when a sentence break separates a determiner from the command', () => {
    expect(applySpokenCommands('I said no. New paragraph Start fresh.')).toBe('I said no.\n\nStart fresh.')
  })

  it('cleans stranded commas and semicolons before newlines, stray punctuation after breaks, and collapses 3+ newlines', () => {
    expect(applySpokenCommands('Hello, new line, world')).toBe('Hello\nworld')
    expect(applySpokenCommands('Done; new paragraph; Next section')).toBe('Done\n\nNext section')
    expect(applySpokenCommands('First. New paragraph. Second.')).toBe('First.\n\nSecond.')
    expect(applySpokenCommands('List: bullet point, alpha; next bullet point: beta')).toBe('List:\n- alpha\n- beta')
    expect(applySpokenCommands('Intro, new paragraph, next paragraph, body')).toBe('Intro\n\nbody')
  })

  it('keeps the words of a sentence when the phrase does not stand at a pause', () => {
    for (const sentence of [
      'The vendor will add new line items to the invoice.',
      'Can you draft new paragraph headings for the report?',
      'We need next line managers to approve it.',
      'Marketing wants new bullet points on the slide.',
      'The factory has two new line supervisors.',
      'He joined as next line in command.',
      'We will add one more bullet point later.',
      'Our competitors announced new line extensions.',
      'New line items were added to the invoice.'
    ]) {
      expect(applySpokenCommands(sentence)).toBe(sentence)
    }
  })

  it('returns plain text untouched when no commands match', () => {
    const plain = 'Regular text.\n  Keep indentation.'
    expect(applySpokenCommands(plain)).toBe(plain)
  })

  it('takes commands spoken in a row, with no punctuation between them', () => {
    expect(applySpokenCommands('Hello. New line new line World.')).toBe('Hello.\n\nWorld.')
    expect(applySpokenCommands('Thanks. New paragraph new line Next item.')).toBe('Thanks.\n\nNext item.')
  })
})
