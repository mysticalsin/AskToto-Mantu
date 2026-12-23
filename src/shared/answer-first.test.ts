import { describe, expect, it } from 'vitest'
import {
  ANSWER_FIRST_RAIL,
  AnswerFirstFilter,
  stripLeadingFiller,
  stripRestatedQuestion,
  wordCount
} from './answer-first'

describe('ANSWER_FIRST_RAIL', () => {
  it('forbids the politeness openers Tony called out, with no em dash', () => {
    expect(ANSWER_FIRST_RAIL).toMatch(/ANSWER FIRST/)
    expect(ANSWER_FIRST_RAIL).toMatch(/Sure/)
    expect(ANSWER_FIRST_RAIL).toMatch(/Let's/)
    expect(ANSWER_FIRST_RAIL).toMatch(/restate the question/)
    expect(ANSWER_FIRST_RAIL).not.toMatch(/—/)
    expect(ANSWER_FIRST_RAIL).not.toMatch(/\bAI\b/)
  })
})

describe('stripLeadingFiller', () => {
  it('drops Sure / Of course / Let me / Let\'s openers', () => {
    expect(stripLeadingFiller('Sure, 68')).toBe('68')
    expect(stripLeadingFiller('Sure. 68')).toBe('68')
    expect(stripLeadingFiller('Of course, use the 4B.')).toBe('use the 4B.')
    expect(stripLeadingFiller("Let's look at the numbers.\n42")).toBe('42')
    expect(stripLeadingFiller('Let me explain. Ship Friday.')).toBe('Ship Friday.')
    expect(stripLeadingFiller('Great question! Paris.')).toBe('Paris.')
    expect(stripLeadingFiller("Here's the answer: 12")).toBe('12')
  })

  it('is idempotent and leaves a clean answer alone', () => {
    expect(stripLeadingFiller('68')).toBe('68')
    expect(stripLeadingFiller('Ship the 4B on Friday.')).toBe('Ship the 4B on Friday.')
    expect(stripLeadingFiller(stripLeadingFiller('Sure, 68'))).toBe('68')
  })

  it('does not strip a later sure that is part of the answer', () => {
    expect(stripLeadingFiller('I am not sure about the date.')).toBe('I am not sure about the date.')
  })

  it('strips a restated question when one is supplied', () => {
    expect(stripLeadingFiller('What is 17 times 4? 68', 'What is 17 times 4?')).toBe('68')
  })
})

describe('stripRestatedQuestion', () => {
  it('drops a first sentence that echoes the question', () => {
    expect(stripRestatedQuestion('What is the capital of France? Paris.', 'What is the capital of France?')).toBe(
      'Paris.'
    )
  })

  it('leaves a short or unrelated first sentence', () => {
    expect(stripRestatedQuestion('Paris.', 'What is the capital of France?')).toBe('Paris.')
    expect(stripRestatedQuestion('No.', 'ok')).toBe('No.')
  })
})

describe('AnswerFirstFilter — streaming', () => {
  it('holds a split Sure, then emits the answer', () => {
    const f = new AnswerFirstFilter()
    expect(f.push('Su')).toBe('')
    expect(f.push('re, 6')).toBe('')
    expect(f.push('8.')).toBe('68.')
    expect(f.push(' done')).toBe(' done')
  })

  it('flushes a one-token numeric answer immediately once complete', () => {
    const f = new AnswerFirstFilter()
    expect(f.push('68')).toBe('')
    expect(f.flush()).toBe('68')
  })

  it('uses the question to drop an echoed opener across chunks', () => {
    const f = new AnswerFirstFilter('What is 17 times 4?')
    expect(f.push('What is 17 times 4? ')).toBe('')
    expect(f.flush()).toBe('')
    // After flush the filter has released; a late answer token still passes.
  })
})

describe('wordCount', () => {
  it('splits on whitespace and ignores empties', () => {
    expect(wordCount('  twelve angry  men ')).toBe(3)
    expect(wordCount('')).toBe(0)
  })
})

describe('ANSWER_FIRST_RAIL format rules', () => {
  it('allows and shapes markdown tables, lists, math and fenced code, even next to a terse register', () => {
    expect(ANSWER_FIRST_RAIL).toMatch(/FORMAT:/)
    expect(ANSWER_FIRST_RAIL).toMatch(/real markdown table/)
    expect(ANSWER_FIRST_RAIL).toMatch(/separator row/)
    expect(ANSWER_FIRST_RAIL).toMatch(/fenced block with a language tag/)
    expect(ANSWER_FIRST_RAIL).toMatch(/explanation goes after the fence/i)
  })

  it('tells the model a follow-up applies to the last Assistant answer, and to reply in the user language', () => {
    expect(ANSWER_FIRST_RAIL).toMatch(/follow-up/)
    expect(ANSWER_FIRST_RAIL).toMatch(/last Assistant answer/)
    expect(ANSWER_FIRST_RAIL).toMatch(/language the user writes in/)
  })

  it('stays short: the rail rides on every typed ask', () => {
    expect(ANSWER_FIRST_RAIL.length).toBeLessThan(1_200)
  })
})

describe('F10: a code fence is never "the question restated"', () => {
  const q = 'Show a Python function that reverses a string.'
  it('keeps an opening fence whose language word appears in the question', () => {
    const t = '```python\ndef f(s):\n    return s[::-1]\n```'
    expect(stripLeadingFiller(t, q)).toBe(t)
    expect(stripRestatedQuestion(t, q)).toBe(t)
  })
  it('keeps a short first line that is only a fragment of the question', () => {
    expect(stripRestatedQuestion('Python\nUse slicing.', q)).toBe('Python\nUse slicing.')
    expect(stripRestatedQuestion('String reversal. Use s[::-1].', q)).toBe('String reversal. Use s[::-1].')
  })
  it('still drops a genuine echo of the whole question', () => {
    expect(stripRestatedQuestion('Show a Python function that reverses a string. Use s[::-1].', q)).toBe('Use s[::-1].')
  })
})

describe('an answer never loses words to the echo and filler filter', () => {
  const stream = (q: string, deltas: string[]): string => {
    const f = new AnswerFirstFilter(q)
    return deltas.map((d) => f.push(d)).join('') + f.flush()
  }
  const everyCut = (q: string, answer: string, want = answer): void => {
    for (let cut = 0; cut <= answer.length; cut++) {
      expect(stream(q, [answer.slice(0, cut), answer.slice(cut)])).toBe(want)
    }
    expect(stream(q, [...answer])).toBe(want)
  }

  it('keeps an opening that repeats the words of the question', () => {
    everyCut(
      'What is a data processing agreement?',
      'A data processing agreement (DPA) is a contract between a controller and a processor.'
    )
  })

  it('keeps a full first sentence that contains or is contained in the question', () => {
    everyCut('Le contrat est signé ?', 'Oui, le contrat est signé. Depuis lundi.')
    everyCut('Fix this: can you send the report today', 'Can you send the report today? Thanks.')
  })

  it('keeps an answer that only starts like a politeness', () => {
    everyCut('Can we ship on Friday?', 'Absolutely not before the audit.')
    everyCut('Can we ship on Friday?', 'Of course not.')
    everyCut('Can you take it?', 'Sure.')
    everyCut('What do I say?', 'Let me check with the team. I will come back Monday.')
    everyCut('Why does it fail?', "Here's why it fails: the key expired.")
  })

  it('still drops a real echo, at every cut', () => {
    everyCut('What is the capital of France?', 'What is the capital of France? Paris.', 'Paris.')
    everyCut('Quelle est la date limite ?', 'Quelle est la date limite ?\nLe 3 mai.', 'Le 3 mai.')
    everyCut('Can we ship on Friday?', 'Sure. Yes, on Friday.', 'Yes, on Friday.')
  })
})
