import { describe, expect, it } from 'vitest'
import { parseActionItems, setRecapActionDone } from './recap-section-parser'

const md = (...lines: string[]): string => lines.join('\n')

describe('setRecapActionDone', () => {
  it('sets and clears one box and leaves every other character', () => {
    const open = md('## Overview', '- [ ] not an action', '', '## Action items', '- [ ] Send it', '* [X] Book it', '')
    const sent = open.replace('- [ ] Send it', '- [x] Send it')
    expect(setRecapActionDone(open, 0, true)).toBe(sent)
    expect(setRecapActionDone(sent, 0, false)).toBe(open)
    expect(setRecapActionDone(open, 1, false)).toBe(open.replace('[X]', '[ ]'))
    expect(setRecapActionDone(open, 1, true)).toBe(open)
  })

  it('counts items as the cards do: nested, numbered, "none" and wrapped headings', () => {
    const text = md(
      '## Prochaines étapes :',
      '1. Envoyer le devis',
      '   - relire les annexes',
      '- None.',
      '',
      '2) [ ] Réserver la salle\r',
      '## Next steps',
      '- Call Acme'
    )
    expect(setRecapActionDone(text, 1, true)).toBe(text.replace('- relire', '- [x] relire'))
    expect(setRecapActionDone(text, 2, true)).toBe(text.replace('[ ] Réserver', '[x] Réserver'))
    expect(setRecapActionDone(text, 3, true)).toBe(text.replace('- Call', '- [x] Call'))
  })

  it('boxes an item written on the heading line', () => {
    const next = setRecapActionDone('## Action items: Send the proposal', 0, true)
    expect(next).toBe('## Action items: [x] Send the proposal')
    expect(parseActionItems('[x] Send the proposal')[0]?.initialDone).toBe(true)
  })

  it('gives back the same text when there is nothing it can safely mark', () => {
    for (const [text, index] of [
      ['## Overview\n- Send it', 0],
      ['## Action items\n- Send it', 1],
      ['## Action items\n- Send it', -1],
      ['## Action items\nNone.', 0],
      ['## Action items\n```\ncode\n```', 0],
      ['## Action items\n| Task | Owner |\n| --- | --- |\n| Send it | Quentin Vale |', 0]
    ] as const) {
      expect(setRecapActionDone(text, index, true)).toBe(text)
    }
  })
})
