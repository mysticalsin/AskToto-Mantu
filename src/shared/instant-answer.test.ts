import { describe, expect, it } from 'vitest'
import { instantAnswer, type InstantAnswerInput } from './instant-answer'

const ask = (prompt: string, extra: Partial<InstantAnswerInput> = {}): string | null =>
  instantAnswer({ prompt, mode: 'answer', inputOrigin: 'user-typed', ...extra })

describe('instantAnswer: exact arithmetic answers locally', () => {
  it.each([
    ['What is 5 times 32?', '160'],
    ['What is 17% of 230?', '39.1'],
    ['(12+8)*3', '60'],
    ['combien font 7 fois 8', '56'],
    ['2^10', '1024'],
    ['100 / 8', '12.5'],
    ['sqrt 144', '12']
  ])('%s -> %s', (prompt, answer) => {
    expect(ask(prompt)).toBe(answer)
  })

  it('reads the English word forms', () => {
    expect(ask('3 plus 4')).toBe('7')
    expect(ask('10 minus 4')).toBe('6')
    expect(ask('6 multiplied by 7')).toBe('42')
    expect(ask('9 divided by 4')).toBe('2.25')
    expect(ask('10 over 4')).toBe('2.5')
    expect(ask('2 to the power of 8')).toBe('256')
    expect(ask('7 squared')).toBe('49')
    expect(ask('3 cubed')).toBe('27')
    expect(ask('20 percent of 50')).toBe('10')
    expect(ask('what is square root of 81')).toBe('9')
    expect(ask('6 x 7')).toBe('42')
    expect(ask('6 × 7 ÷ 2')).toBe('21')
  })

  it('reads the French word forms', () => {
    expect(ask('3 plus 4')).toBe('7')
    expect(ask('10 moins 4')).toBe('6')
    expect(ask('6 multiplié par 7')).toBe('42')
    expect(ask('9 divisé par 4')).toBe('2.25')
    expect(ask('20 pour cent de 50')).toBe('10')
    expect(ask('20 % de 50')).toBe('10')
    expect(ask('racine carrée de 81')).toBe('9')
    expect(ask("c'est combien 7 fois 8")).toBe('56')
    expect(ask('calcule 7 fois 8')).toBe('56')
    expect(ask('combien fait 9 fois 9 ?')).toBe('81')
  })

  it('strips wrappers case-insensitively', () => {
    for (const prompt of [
      'WHAT IS 6*7',
      "What's 6*7?",
      'how much is 6*7',
      'Calculate 6*7',
      'compute 6*7 =',
      'please 6*7',
      '6*7 please',
      'what is 6*7 please?',
      '6*7.'
    ]) {
      expect(ask(prompt)).toBe('42')
    }
  })

  it('follows precedence, parentheses, unary minus and right-associative powers', () => {
    expect(ask('2 + 3 * 4')).toBe('14')
    expect(ask('(2 + 3) * 4')).toBe('20')
    expect(ask('-2^2')).toBe('-4')
    expect(ask('2^3^2')).toBe('512')
    expect(ask('2 * -3')).toBe('-6')
    expect(ask('10 - 2 - 3')).toBe('5')
    expect(ask('what is minus 3 plus 5')).toBe('2')
  })

  it('takes thousands separators only in groups of three', () => {
    expect(ask('1,250,000 / 2')).toBe('625000')
    expect(ask('1,250,000 + 1')).toBe('1250001')
    expect(ask('1,25 + 1')).toBeNull()
    expect(ask('1,2505 + 1')).toBeNull()
    expect(ask('12,34,567 + 1')).toBeNull()
  })

  it('refuses a separator a French reader would take as a decimal comma or a grouping dot', () => {
    expect(ask('1,500 + 50')).toBeNull()
    expect(ask('combien font 1,500 fois 2')).toBeNull()
    expect(ask('combien font 1.500 fois 2')).toBeNull()
    expect(ask('1.500 plus 1')).toBe('2.5')
    expect(ask('combien font 1.5 fois 2')).toBe('3')
  })

  it('takes decimals and negatives', () => {
    expect(ask('2.5 * 4')).toBe('10')
    expect(ask('2.5 - 1.5')).toBe('1')
    expect(ask('-4 + 10')).toBe('6')
  })

  it('rounds to 15 significant digits and trims trailing zeros', () => {
    expect(ask('1 / 3')).toBe('0.333333333333333')
    expect(ask('2 / 3')).toBe('0.666666666666667')
    expect(ask('0.1 + 0.2')).toBe('0.3')
    expect(ask('1 / 8')).toBe('0.125')
    expect(ask('100000 / 3')).toBe('33333.3333333333')
  })

  it('never answers a large non-integer with a rounded wrong value', () => {
    expect(ask('12345678901 / 2')).toBeNull()
    expect(ask('123456789012.5 * 1')).toBeNull()
    expect(ask('123456789 / 2')).toBe('61728394.5')
  })

  it('refuses a result whose intermediate step left the exact integer range', () => {
    expect(ask('99999999999999 * 99 / 99')).toBeNull()
    expect(ask('99999999999999 * 99')).toBeNull()
    expect(ask('9007199254740993 - 1')).toBeNull()
  })

  it('refuses a spoken root followed by another operator, but not a parenthesised one', () => {
    expect(ask('square root of 16 plus 9')).toBeNull()
    expect(ask('sqrt 16 * 2')).toBeNull()
    expect(ask('sqrt(16) + 9')).toBe('13')
    expect(ask('(sqrt 16) + 9')).toBe('13')
  })

  it('keeps large exact integers as plain digits and refuses beyond 1e15', () => {
    expect(ask('123456789 * 1000')).toBe('123456789000')
    expect(ask('999999999999999 + 0')).toBe('999999999999999')
    expect(ask('10^15 * 10')).toBeNull()
    expect(ask('10^400')).toBeNull()
    expect(ask('9^9^9')).toBeNull()
  })

  it('returns null for division by zero and invalid roots', () => {
    expect(ask('1/0')).toBeNull()
    expect(ask('0/0')).toBeNull()
    expect(ask('sqrt of -4')).toBeNull()
  })

  it('never produces an em dash', () => {
    for (const prompt of ['-4 + 1', '1 / 3', '2^10', '5 - 9']) {
      expect(ask(prompt) ?? '').not.toContain('—')
    }
  })
})

describe('instantAnswer: anything not wholly arithmetic goes to the model', () => {
  it.each([
    'What is 5 times 32 apples',
    'who is 5 times champion',
    '5 times',
    'what is the time',
    '5',
    'what is 5?',
    '(5)',
    '5 plus',
    '* 5',
    '5 + * 3',
    '(1 + 2',
    '1 + 2)',
    '5 5',
    '2 3 plus 4',
    '5 % 3',
    '50%',
    '10 km + 5 km',
    '$5 + $3',
    '5 + 3 about',
    'x + 3',
    '5x3',
    '0x10',
    '2**3',
    '5 — 3',
    '5 + 3 and then tell me a joke',
    '1.2.3 + 1',
    '',
    '   '
  ])('%j -> null', (prompt) => {
    expect(ask(prompt)).toBeNull()
  })

  it('does not read dates or phone numbers as arithmetic', () => {
    expect(ask('10/12/2024')).toBeNull()
    expect(ask('2026-11-18')).toBeNull()
    expect(ask('514-555-1234')).toBeNull()
  })

  it('never evaluates code', () => {
    for (const prompt of ['constructor', 'process.exit(1)', 'this.constructor', '(()=>1)()', '1;2', '`1+1`', 'a=1']) {
      expect(ask(prompt)).toBeNull()
    }
  })

  it('caps the prompt at 200 characters', () => {
    const exact = `1${' + 1'.repeat(49)}`
    expect(exact.length).toBeLessThanOrEqual(200)
    expect(ask(exact)).toBe('50')
    const tooLong = `1${' + 1'.repeat(80)}`
    expect(tooLong.length).toBeGreaterThan(200)
    expect(ask(tooLong)).toBeNull()
  })
})

describe('instantAnswer: only a plain typed answer-mode ask qualifies', () => {
  it('answers when every gate passes', () => {
    expect(ask('5 times 32')).toBe('160')
  })

  it.each<[string, Partial<InstantAnswerInput>]>([
    ['a deeper ask', { depth: 'deeper' }],
    ['a think depth', { depth: 'think' }],
    ['a deep depth', { depth: 'deep' }],
    ['an ask with attachments', { hasAttachments: true }],
    ['an ask with screen context', { hasScreenContext: true }],
    ['a vision ask', { mode: 'vision' }],
    ['a suggest ask', { mode: 'suggest' }],
    ['a recap ask', { mode: 'recap' }],
    ['a spoken input', { inputOrigin: 'user-spoken-by-owner' }],
    ['an input of unknown origin', { inputOrigin: undefined }]
  ])('%s goes to the model', (_label, extra) => {
    expect(ask('5 times 32', extra)).toBeNull()
  })
})
