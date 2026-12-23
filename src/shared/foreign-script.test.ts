import { describe, expect, it } from 'vitest'
import { dropForeignScript } from './foreign-script'

const english = ['We can start on Monday.', 'That works for the budget.']

describe('text in a script the meeting does not use', () => {
  it('removes a stray word a recognizer adds to a Latin line', () => {
    expect(dropForeignScript('I will send the proposal by Friday. Тихо.', english)).toBe(
      'I will send the proposal by Friday.'
    )
  })

  it('drops a one-word line in another script in a meeting that has only used Latin', () => {
    expect(dropForeignScript('Тихо.', english)).toBe('')
    expect(dropForeignScript('אינן הום', english)).toBe('')
  })

  it('keeps a script the meeting uses, a longer switch of language, and the first line', () => {
    expect(dropForeignScript('Да.', [...english, 'Добрый день, коллеги.'])).toBe('Да.')
    expect(dropForeignScript('Добрый день, коллеги, начинаем встречу.', english)).toBe(
      'Добрый день, коллеги, начинаем встречу.'
    )
    expect(dropForeignScript('Тихо.', [])).toBe('Тихо.')
    expect(dropForeignScript('次の会議は来週の火曜日です', english)).toBe('次の会議は来週の火曜日です')
    expect(dropForeignScript('次の会議は Teams で行います', ['よろしくお願いします', '始めましょう'])).toBe(
      '次の会議は Teams で行います'
    )
    expect(dropForeignScript('Très bien, à 120 000 € près.', english)).toBe('Très bien, à 120 000 € près.')
  })

  it('keeps a sentence in a new script that follows a longer English one in the same line', () => {
    const russian = 'Thank you all for joining us today. Сегодня мы обсудим бюджет.'
    expect(dropForeignScript(russian, english)).toBe(russian)
    const japanese = 'OK thanks everyone 次の会議は来週の火曜日です'
    expect(dropForeignScript(japanese, english)).toBe(japanese)
  })
})
