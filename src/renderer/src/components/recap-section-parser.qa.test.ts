import { describe, expect, it } from 'vitest'
import { parseQaEntries } from './recap-section-parser'

describe('a question and its answer on one line', () => {
  it.each([
    ['Q: What is the SLA? A: 99.9%', 'What is the SLA?', '99.9%'],
    ['- **Q:** Who signs — **A:** Marie', 'Who signs', 'Marie'],
    ['Question :  Qui signe -  Réponse : Marie', 'Qui signe', 'Marie'],
    ['Q: Plan B - or C -- A: C', 'Plan B - or C -', 'C']
  ])('%s', (line, question, answer) => {
    expect(parseQaEntries(line)).toEqual([{ kind: 'qa', question, answer, unresolved: false }])
  })

  it('a long run of blanks in the line does not hold the window up', () => {
    const start = performance.now()
    const blanks = ' '.repeat(600)
    expect(parseQaEntries(`Q:${blanks}.`)).toEqual([{ kind: 'plain', text: `Q:${blanks}.` }])
    expect(parseQaEntries(`Q:${blanks}Who signs${blanks}A:${blanks}Marie`)).toEqual([
      { kind: 'qa', question: 'Who signs', answer: 'Marie', unresolved: false }
    ])
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
