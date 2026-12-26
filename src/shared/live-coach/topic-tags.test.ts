import { describe, expect, it } from 'vitest'
import { TopicTagSchema } from './sources'
import { topicTags } from './topic-tags'
import type { CaptureItem } from './types'

const cap = (kind: CaptureItem['kind'], text: string, t: number): CaptureItem => ({
  kind,
  text,
  t,
  by: 'them',
  source: 'model'
})

describe('topicTags', () => {
  it('returns nothing when there is no pain or tool', () => {
    expect(topicTags([])).toEqual([])
    expect(
      topicTags([
        cap('commitment', 'I will send the security pack', 2),
        cap('person', 'Ada Northwind', 3),
        cap('pain', '   ', 4)
      ])
    ).toEqual([])
    expect(topicTags([cap('pain', 'the and for our', 1)])).toEqual([])
  })

  it('keeps only pain and tool, newest first, at most three tags of three words', () => {
    expect(
      topicTags([
        cap('pain', 'alpha beta', 1),
        cap('commitment', 'the zebra quartet ships tonight', 9),
        cap('tool', 'beta', 2)
      ])
    ).toEqual(['beta', 'alpha beta'])
    expect(
      topicTags([
        cap('tool', 'one', 1),
        cap('pain', 'two', 2),
        cap('tool', 'three', 3),
        cap('pain', 'four', 4)
      ])
    ).toEqual(['four', 'three', 'two'])
    expect(topicTags([cap('pain', 'alpha beta gamma delta epsilon', 1)])).toEqual(['alpha beta gamma'])
  })

  it('drops stop words, digits, emails, urls and tokens longer than 24 characters', () => {
    expect(
      topicTags([
        cap('pain', 'our onboarding approvals take far too long for every regional team', 1)
      ])
    ).toEqual(['onboarding approvals take'])
    expect(
      topicTags([
        cap(
          'tool',
          'email ada@northwind.example see https://northwind.example/path tool sap-v2 and netsuite',
          1
        )
      ])
    ).toEqual(['email see tool'])
    expect(topicTags([cap('pain', `${'x'.repeat(25)} sap`, 1)])).toEqual(['sap'])
    expect(topicTags([cap('tool', 'x'.repeat(25), 1)])).toEqual([])
    expect(topicTags([cap('tool', 'y'.repeat(24), 1)])).toEqual(['y'.repeat(24)])
    expect(topicTags([cap('pain', 'owner：ada＠example.test rollout', 1)])).toEqual(['rollout'])
    expect(topicTags([cap('tool', 'deadline: tomorrow', 1)])).toEqual(['tomorrow'])
  })

  it('keeps French and accented words, and folds compatibility characters', () => {
    expect(
      topicTags([cap('pain', "L'intégration du processus est trop lente pour l'équipe régionale", 1)])
    ).toEqual(['intégration processus lente'])
    expect(topicTags([cap('tool', 'Café rollout delays', 1)])).toEqual(['café rollout delays'])
    expect(topicTags([cap('tool', 'ＳＡＰ invoices', 1)])).toEqual(['sap invoices'])
  })

  it('dedupes, treats a later equal timestamp as newer, and never emits a sentence', () => {
    expect(topicTags([cap('pain', 'SAP', 1), cap('tool', 'sap', 2)])).toEqual(['sap'])
    expect(topicTags([cap('pain', 'alpha', 1), cap('tool', 'beta', 1)])).toEqual(['beta', 'alpha'])
    const [tag] = topicTags([
      cap('pain', 'our onboarding approvals take far too long for every regional team', 1)
    ])
    expect(tag.split(/\s+/).length).toBeLessThanOrEqual(3)
    expect(tag.length).toBeLessThanOrEqual(32)
    expect(tag).not.toContain('regional')
  })

  it('shrinks a tag to 32 characters by dropping trailing words', () => {
    const word = 'a'.repeat(12)
    expect(topicTags([cap('pain', `${word} ${word} ${word}`, 1)])).toEqual([`${word} ${word}`])
    expect(topicTags([cap('tool', `${'a'.repeat(20)} ${'b'.repeat(20)} ${'c'.repeat(20)}`, 1)])).toEqual([
      'a'.repeat(20)
    ])
  })

  it('every tag matches the wire schema', () => {
    const tags = topicTags([
      cap('pain', 'our onboarding approvals take far too long for every regional team', 1),
      cap('tool', "L'intégration du processus est trop lente", 2),
      cap('tool', 'Café rollout', 3),
      cap('pain', 'ＳＡＰ', 4)
    ])
    expect(tags.length).toBeGreaterThan(0)
    for (const tag of tags) expect(TopicTagSchema.safeParse(tag).success, tag).toBe(true)
  })
})
