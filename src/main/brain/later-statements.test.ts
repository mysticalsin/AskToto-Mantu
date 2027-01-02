/** A fact corrected later in the same meeting is never stored in its old form (invented meetings). */
import { describe, expect, it } from 'vitest'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { verifyDealCloseDate, verifyExtraction } from './extraction-normalization'
import { commitmentKey } from './entity-values'

/** "Y: text" / "T: text" / "T(Name): text" as the saved meeting writes them. */
const md = (...lines: string[]): string =>
  lines
    .map((l, i) => {
      const [, who, name, text] = l.match(/^(Y|T)(?:\(([^)]+)\))?: (.*)$/)!
      const label = who === 'Y' ? 'You' : name ? `Them (${name})` : 'Them'
      return `**[10:00:${String(i).padStart(2, '0')}] ${label}:** ${text}`
    })
    .join('\n\n')

const x = (part: Record<string, unknown>): MeetingExtraction => MeetingExtractionSchema.parse(part)
const promise = (text: string, quote: string, due = '', by = 'you') => ({
  text,
  by,
  due_hint: due,
  quote,
  confidence: 'EXTRACTED'
})
const signal = (statement: string, quote: string) => ({ kind: 'neutral', statement, quote, confidence: 'EXTRACTED' })

describe('a value corrected later is kept in its later form', () => {
  it.each([
    ['T: We start on the 5th. No, the 12th.', 'Start on the 5th', 'We start on the 5th.', 'Start on the 12th'],
    [
      'T: The discount is 20 percent, sorry, 15.',
      'Discount of 20 percent',
      'The discount is 20 percent',
      'Discount of 15 percent'
    ],
    ['T: We open 15 stores, sorry, 12 stores.', 'Open 15 stores', 'We open 15 stores', 'Open 12 stores'],
    [
      'T: La recette est prévue en avril. Ah non, pardon, en mai.',
      'Recette en avril',
      'La recette est prévue en avril.',
      'Recette en mai'
    ],
    ['T: Arrancamos el lunes, perdón, el martes.', 'Arrancar el lunes', 'Arrancamos el lunes', 'Arrancar el martes'],
    [
      'T: A taxa é de 30 por cento, aliás, 25.',
      'Taxa de 30 por cento',
      'A taxa é de 30 por cento',
      'Taxa de 25 por cento'
    ],
    [
      'T: The expiry is end of September, not end of June.',
      'Contract expires end of June',
      'The expiry is end of September, not end of June.',
      'Contract expires end of September'
    ]
  ])('%s', (said, statement, quote, kept) => {
    const out = verifyExtraction(x({ signals: [signal(statement, quote)] }), md(said))
    expect(out.signals[0].statement).toBe(kept)
  })

  it('reaches a promise and its timing when the correction comes minutes later', () => {
    const t = md(
      'T: The go live for the second port was meant to be the first of June.',
      'Y: Noted.',
      'T: Correction on the second port: it is the first of September, not June.'
    )
    const out = verifyExtraction(
      x({
        commitments: [
          promise(
            'Prepare go live for the second port',
            'The go live for the second port was meant to be the first of June.',
            'June'
          )
        ]
      }),
      t
    )
    expect(out.commitments[0].due_hint).toBe('September')
  })

  it('reaches the fact quoted from where the refused value was first said', () => {
    const t = md(
      'T: The hosting contract with the current supplier ends end of June.',
      'Y: Noted.',
      'T: A small correction, the hosting contract ends end of September, not end of June.'
    )
    const out = verifyExtraction(
      x({
        signals: [
          signal(
            'The hosting contract ends end of June',
            'The hosting contract with the current supplier ends end of June.'
          )
        ]
      }),
      t
    )
    expect(out.signals[0].statement).toBe('The hosting contract ends end of September')
  })

  it('gives a promise to the person who took it over', () => {
    const out = verifyExtraction(
      x({
        people: [{ name: 'Sam Rivers' }],
        commitments: [promise('Send the price list', "I'll send the price list.")]
      }),
      md("Y: I'll send the price list. Actually Sam will.")
    )
    expect(out.commitments[0].by).toBe('Sam Rivers')
  })
})

describe('what cannot be settled is marked unconfirmed', () => {
  it('a decision taken back later is not flipped, only marked', () => {
    const t = md('T: The pilot budget is approved.', 'Y: Great.', 'T: Actually the pilot budget is on hold after all.')
    const out = verifyExtraction(x({ signals: [signal('Pilot budget approved', 'The pilot budget is approved.')] }), t)
    expect(out.signals[0]).toMatchObject({ statement: 'Pilot budget approved (unconfirmed)', confidence: 'AMBIGUOUS' })
  })

  it('two values for the same thing with no correction word', () => {
    const t = md('T: The rollout workshop is on the 5th.', 'Y: Fine.', 'T: The rollout workshop is on the 12th.')
    const out = verifyExtraction(
      x({ signals: [signal('Rollout workshop on the 5th', 'The rollout workshop is on the 5th.')] }),
      t
    )
    expect(out.signals[0].confidence).toBe('AMBIGUOUS')
  })

  it('a corrected close date never verifies', () => {
    const t = md('T: We sign on the 5th of May. No, sorry, the 12th of May.')
    expect(verifyDealCloseDate({ value: '5 May', quote: 'We sign on the 5th of May.' }, t)).toBe(false)
  })

  it('is applied once', () => {
    const t = md('T: The pilot budget is approved.', 'T: The pilot budget is on hold after all.')
    const once = verifyExtraction(x({ signals: [signal('Pilot budget approved', 'The pilot budget is approved.')] }), t)
    expect(verifyExtraction(once, t).signals[0].statement).toBe('Pilot budget approved (unconfirmed)')
  })
})

describe('correct facts are left alone', () => {
  it('does not take back a decision because the model added a word another sentence holds', () => {
    const said = 'T: The committee approved the scope. The billing part is on hold for another project.'
    const out = verifyExtraction(
      x({ signals: [signal('The committee approved the project scope', 'The committee approved the scope.')] }),
      md(said)
    )
    expect(out.signals[0].confidence).toBe('EXTRACTED')
  })

  it('leaves a fact that already tells the change, in another language than the correction', () => {
    const said = ['T: São 18 usuários no piloto.', 'T: Não são 18 usuários, são 25 usuários.']
    const statement = 'Pilot grew from 18 to 25 users'
    const out = verifyExtraction(x({ signals: [signal(statement, said[0].slice(3))] }), md(...said))
    expect(out.signals[0].statement).toBe(statement)
  })

  it.each([
    ['T: The pilot ends on the 5th. The rollout starts on the 12th.', 'Pilot ends on the 5th'],
    ['T: We can accept an uplift, but not 15 percent.', 'Client refuses 15 percent'],
    ['T: No, we have 8 depots and 3 planners.', 'There are 8 depots'],
    ['T: We start on the 12th, not the 5th.', 'Start on the 12th'],
    ['T: The audit is on the 7th. Actually, the logs are kept 30 days.', 'Audit on the 7th'],
    ['T: The pilot budget is approved. The hiring plan is on hold.', 'Pilot budget approved'],
    ['T: Actually Sam will be on leave.', 'Pilot budget approved']
  ])('%s', (said, statement) => {
    const out = verifyExtraction(x({ signals: [signal(statement, said.slice(3).split('. ')[0])] }), md(said))
    expect(out.signals[0]).toMatchObject({ statement, confidence: 'EXTRACTED' })
  })
})

describe('a correction never damages the value or another fact', () => {
  it.each([
    ['T: The budget is $20,000. No, sorry, 25,000.', 'Budget of $20,000', 'Budget of $25,000'],
    ['T: The budget is €40,000. Actually, 45,000.', 'Budget of €40,000', 'Budget of €45,000']
  ])('keeps the currency: %s', (said, statement, kept) => {
    const out = verifyExtraction(x({ signals: [signal(statement, said.slice(3).split(' No')[0])] }), md(said))
    expect(out.signals[0].statement).toBe(kept)
  })

  it.each([
    ['T: The budget is 20k, sorry, 25.', 20000, 'The budget is 20k', 25000],
    ['T: The budget is 2 million, no, 3.', 2000000, 'The budget is 2 million', 3000000]
  ])('keeps the thousands or millions: %s', (said, value, quote, kept) => {
    const fact = { kind: 'amount', value, unit: 'EUR', quote, confidence: 'EXTRACTED' }
    const out = verifyExtraction(x({ numeric_facts: [fact] }), md(said))
    expect(out.numeric_facts[0].value).toBe(kept)
  })

  it.each([
    ['T: The budget is 500k. No, 2 million.', 'Budget of 500k'],
    ['T: The budget is $20,000. No, 25.', 'Budget of $20,000'],
    ['T: The discount is 20 percent. Actually 15 percent of users churn.', 'Discount of 20 percent']
  ])('only marks what it cannot rewrite: %s', (said, statement) => {
    const out = verifyExtraction(x({ signals: [signal(statement, said.slice(3).split('.')[0])] }), md(said))
    expect(out.signals[0].statement).toBe(`${statement} (unconfirmed)`)
  })

  it('leaves another thing that happens to share the old value', () => {
    const t = md('T: The launch is on the 5th.', 'T: The audit is on the 5th. No, the 12th.')
    const out = verifyExtraction(
      x({
        signals: [
          signal('Launch on the 5th', 'The launch is on the 5th.'),
          signal('Audit on the 5th', 'The audit is on the 5th.')
        ]
      }),
      t
    )
    expect(out.signals.map((s) => s.statement)).toEqual(['Launch on the 5th', 'Audit on the 12th'])
  })

  it('keeps a promise the same promise, so a mark on it survives', () => {
    expect(commitmentKey('Send the deck. (unconfirmed)')).toBe(commitmentKey('send the deck'))
  })
})
