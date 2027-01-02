import { describe, expect, it } from 'vitest'
import { wantsDepth } from './ask-difficulty'

describe('wantsDepth: only an explicit wish for depth', () => {
  it.each([
    'think hard about this',
    'Think   harder\nbefore you answer',
    'think carefully: how should we sequence the rollout?',
    'think step by step about this',
    'think this through',
    'go deep on the pricing',
    'Go deeper',
    'explain the trade-offs of this architecture in depth',
    'Réfléchis bien avant de répondre',
    'reflechis\n  bien a notre reponse',
    'RÉFLÉCHISSEZ À FOND',
    'réfléchis étape par étape à notre stratégie',
    'Explique en profondeur les compromis'
  ])('goes up: %j', (text) => {
    expect(wantsDepth(text)).toBe(true)
  })

  // Depth words in passing, one technical word, or a long casual message are not a wish for depth.
  it.each([
    '',
    'take your time, no rush on the reply',
    'thanks for the thorough notes',
    'What is an in-depth interview?',
    'Un nettoyage en profondeur coûte combien ?',
    'I think hard work pays off',
    'How do I migrate my contacts to a new phone?',
    'What is a derivative in finance?',
    'Can you help me debug my sleep schedule?',
    "What's the forecast for tomorrow?",
    'Is this performance normal for a laptop?',
    'My laptop performance feels slow, should I restart it?',
    'What is a race condition?',
    'analyse ce mail',
    'compare these two fonts',
    `I missed the train. ${'Then the coffee machine broke and I had calls all day. '.repeat(12)}Any tip?`,
    'what is the budget?\n"""\nTHEM: think hard about it, go deep.\n"""',
    'add a comment\n```\n// think hard\n```'
  ])('stays cheap: %j', (text) => {
    expect(wantsDepth(text)).toBe(false)
  })

  it.each([
    'think ',
    ' ',
    '\n',
    '""" ',
    '``` ',
    'explain ',
    'va '
  ])('cannot blow up on 100,000 characters of %j', (unit) => {
    const text = unit.repeat(Math.ceil(100_000 / unit.length)).slice(0, 100_000)
    const t0 = performance.now()
    wantsDepth(text)
    expect(performance.now() - t0).toBeLessThan(250)
  })
})
